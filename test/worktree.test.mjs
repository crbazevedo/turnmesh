import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative as pathRelative } from 'node:path'
import { appendEvent, readEvents } from '../src/events.mjs'
import { runLoop } from '../src/runner.mjs'
import { createWorktree, releaseWorktree } from '../src/worktree.mjs'

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-keep-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'repo')
  const git = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim() }
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'hi\n'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'init')
  const commit = (cwd, file) => { writeFileSync(join(cwd, file), file); git(cwd, 'add', '.'); git(cwd, 'commit', '-q', '-m', file) }
  return { repo, base: join(dir, 'wts'), git, commit, log: join(dir, 'events.jsonl') }
}

test('releaseWorktree keeps commits, edits and new files, and removes the rest', (t) => {
  const { repo, base, git, commit } = setup(t)
  const make = (id) => createWorktree(repo, id, base)

  const committed = make('committed')
  commit(committed.path, 'work.txt')
  assert.deepEqual(releaseWorktree(repo, committed), { path: null, branches: ['turnmesh/committed'] })
  assert.equal(git(repo, 'show', 'turnmesh/committed:work.txt'), 'work.txt')
  assert.equal(make('committed').branch, 'turnmesh/committed+2', 'kept work is not reused or overwritten')

  // A personal setting that hides new files must not get them deleted.
  git(repo, 'config', 'status.showUntrackedFiles', 'no')
  for (const file of ['a.txt', 'new.txt']) {
    const wt = make(`edited-${file}`)
    writeFileSync(join(wt.path, file), 'edit')
    assert.deepEqual(releaseWorktree(repo, wt), { path: wt.path, branches: [wt.branch] })
    assert.ok(existsSync(join(wt.path, file)))
  }

  const detached = make('detached')
  git(detached.path, 'checkout', '-q', '--detach'); commit(detached.path, 'lost.txt')
  assert.equal(releaseWorktree(repo, detached).path, detached.path)

  const moved = make('moved')
  git(moved.path, 'checkout', '-q', '-b', 'other'); commit(moved.path, 'other.txt')
  assert.deepEqual(releaseWorktree(repo, moved), { path: null, branches: ['other'] })

  const back = make('back')
  git(back.path, 'checkout', '-q', '-b', 'side'); commit(back.path, 'side.txt'); git(back.path, 'checkout', '-q', back.branch)
  assert.deepEqual(releaseWorktree(repo, back, { keep: true }), { path: back.path, branches: [back.branch, 'side'] })
  assert.deepEqual(releaseWorktree(repo, back), { path: null, branches: ['side'] })

  const again = make('again')
  commit(again.path, 'again.txt'); releaseWorktree(repo, again)
  git(repo, 'worktree', 'add', '-q', again.path, again.branch)
  assert.deepEqual(releaseWorktree(repo, make('again')), { path: null, branches: [again.branch] }, 'a kept branch opened again')

  const stray = make('stray')
  git(stray.path, 'checkout', '-q', '--detach'); commit(stray.path, 'stray.txt'); git(stray.path, 'checkout', '-q', stray.branch)
  assert.equal(releaseWorktree(repo, stray).path, stray.path, 'a commit on no branch')

  const marked = make('marked')
  git(marked.path, 'update-index', '--assume-unchanged', 'a.txt'); writeFileSync(join(marked.path, 'a.txt'), 'edit')
  assert.equal(releaseWorktree(repo, marked).path, marked.path, 'an edit git was told to ignore')

  const rebasing = make('rebasing')
  commit(rebasing.path, 'step.txt'); writeFileSync(join(rebasing.path, 'a.txt'), 'edit')
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', 'rebase', '--autostash', '-x', 'false', 'HEAD~1'], { cwd: rebasing.path })
  assert.equal(releaseWorktree(repo, rebasing).path, rebasing.path, 'a rebase stopped halfway')

  const gone = make('gone')
  commit(gone.path, 'gone.txt'); git(repo, 'worktree', 'remove', gone.path)
  assert.deepEqual(releaseWorktree(repo, gone), { path: null, branches: [gone.branch] })

  const merged = make('merged')
  commit(merged.path, 'merged.txt'); git(repo, 'merge', '-q', merged.branch)
  assert.equal(releaseWorktree(repo, merged), null)
  assert.equal(git(repo, 'branch', '--list', merged.branch), '')

  git(repo, 'config', 'core.logAllRefUpdates', 'false')
  const unlogged = make('unlogged')
  assert.equal(releaseWorktree(repo, unlogged).path, unlogged.path, 'no history to check')
})

test('createWorktree reuses only a real worktree on the expected branch', (t) => {
  const { repo, base, git } = setup(t)
  const wt = createWorktree(repo, 'x', base)
  assert.equal(createWorktree(repo, 'x', base).reused, true)
  assert.notEqual(createWorktree(repo, 'a/b', base).path, createWorktree(repo, 'a-b', base).path)
  const relative = createWorktree(repo, 'relative', pathRelative(process.cwd(), base))
  assert.ok(existsSync(join(relative.path, 'a.txt')))
  git(wt.path, 'checkout', '-q', '-b', 'elsewhere')
  assert.match(createWorktree(repo, 'x', base).error, /not a worktree on turnmesh\/x/)
  const inside = join(repo, 'wts')
  mkdirSync(join(inside, 'plain'), { recursive: true })
  assert.equal(createWorktree(repo, 'plain', inside).ok, false, 'a plain folder inside the repository')
})

test('runLoop logs where the work of successful and failed tasks was kept', async (t) => {
  const { repo, base, commit, log } = setup(t)
  for (const id of ['good', 'bad', 'idle']) appendEvent(log, { type: 'task_added', task: { id, title: id, kind: 'review', effort: 'S' } })
  await runLoop({
    logPath: log, repoDir: repo, worktreeBaseDir: base, maxTicks: 6,
    config: { wip: 1, harnesses: ['claude'], capacity: { claude: 1 } },
    budgetsProvider: () => ({ claude: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 10 } } }),
    executeTask: async (task, { cwd }) => {
      if (task.id === 'good') commit(cwd, 'good.txt')
      if (task.id === 'bad') { writeFileSync(join(cwd, 'half.txt'), 'half'); throw new Error('boom') }
      return { ok: true }
    }
  })
  const end = (id) => readEvents(log).find((e) => ['task_completed', 'task_failed'].includes(e.type) && e.taskId === id)
  assert.equal(end('good').type, 'task_completed')
  assert.deepEqual(end('good').work, { path: null, branches: ['turnmesh/good-a1'] })
  assert.equal(end('bad').type, 'task_failed')
  assert.ok(existsSync(join(end('bad').work.path, 'half.txt')))
  assert.equal(end('idle').work, undefined)
})

test('every task name gets a folder and branch of its own', (t) => {
  const { repo, base, commit } = setup(t)
  const ids = ['v1..v2', 'v1.v2', 'v1-v2', 'v1...v2', '.env', 'env', 'env.', 'a.lock', 'a.LOCK', 'a-lock', 'x.lock.', '..', '.', '-', '', '@', 'a@{1}', 'feat/x', 'ação', 'a b~^:?*[\\', 'z'.repeat(300), 'z'.repeat(301), 'v1..v2-a1']
  const made = ids.map((id) => { const wt = createWorktree(repo, id, base); assert.equal(wt.ok, true, `${id}: ${wt.error}`); return wt })
  assert.equal(new Set(made.map((wt) => wt.path)).size, ids.length)
  assert.equal(new Set(made.map((wt) => wt.branch)).size, ids.length)
  assert.equal(made[1].branch, 'turnmesh/v1.v2', 'a name git accepts is kept as it is')

  const first = createWorktree(repo, 'n', base)
  commit(first.path, 'n.txt'); releaseWorktree(repo, first)
  assert.notEqual(createWorktree(repo, 'n', base).path, createWorktree(repo, 'n-2', base).path)
})
