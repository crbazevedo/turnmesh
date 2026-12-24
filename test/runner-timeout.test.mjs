import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendEvent, projectState, readEvents } from '../src/events.mjs'
import { runLoop } from '../src/runner.mjs'

const never = () => new Promise(() => {})

function setup(t, ...ids) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-hang-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const logPath = join(dir, 'events.jsonl')
  for (const id of ids) appendEvent(logPath, { type: 'task_added', task: { id, title: id, kind: 'code', effort: 'S' } })
  const run = (executeTask, config, extra) => runLoop({
    logPath, executeTask, config: { harnesses: ['a'], capacity: { a: 1 }, wip: 1, staleActiveSec: 0.2, ...config },
    budgetsProvider: () => ({ a: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 1 } } }), ...extra
  })
  return { dir, logPath, run, events: (type) => readEvents(logPath).filter((e) => e.type === type), task: (id) => projectState(readEvents(logPath)).tasks.find((x) => x.id === id) }
}

test('a task that never answers is timed out and the loop goes on', async (t) => {
  for (const config of [{}, { schedulerMode: 'batch_turn' }]) {
    const s = setup(t, 'hung', 'next')
    await s.run((task) => task.id === 'hung' ? never() : Promise.resolve({ ok: true }), config)
    assert.deepEqual([s.task('hung').status, s.task('hung').lastTriage.category, s.task('next').status], ['bloqueada', 'timeout_unresponsive', 'concluida'])
  }
  const wordy = setup(t)
  appendEvent(wordy.logPath, { type: 'task_added', task: { id: 'x', kind: 'code', effort: 'S', note: 'Return HTTP 429 over quota' } })
  let calls = 0
  await wordy.run(() => { calls += 1; return never() })
  assert.deepEqual([calls, wordy.task('x').status, wordy.events('harness_unavailable').length], [1, 'bloqueada', 0], 'its notes are not mistaken for an outage')
  const last = setup(t, 'hung')
  await last.run(never, {}, { maxTicks: 1 })
  assert.match(last.events('task_failed')[0].reason, /^timeout/, 'also when no ticks are left')
})

test('an answer after the timeout is logged and changes nothing', async (t) => {
  for (const [late, ok] of [[() => ({ ok: true, tokens: 5 }), true], [() => { throw new Error('late') }, false]]) {
    const s = setup(t, 'x')
    await s.run(() => new Promise((r) => setTimeout(r, 500)).then(late))
    const before = s.task('x')
    while (!s.events('task_late_result').length) await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual([s.events('task_late_result')[0].ok, s.task('x')], [ok, before])
    assert.equal(s.events('task_completed').length, 0)
  }
})

test('the folder of a timed-out task is kept, because it may still be in use', async (t) => {
  const s = setup(t, 'x')
  const repoDir = join(s.dir, 'repo'); mkdirSync(repoDir)
  for (const a of [['init', '-q'], ['commit', '-q', '--allow-empty', '-m', 'i']]) assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repoDir }).status, 0)
  let cwd
  await s.run((task, opts) => { cwd = opts.cwd; return never() }, {}, { repoDir, worktreeBaseDir: join(s.dir, 'wts') })
  assert.ok(existsSync(cwd)); writeFileSync(join(cwd, 'still-working.txt'), '')
  assert.equal(s.events('task_failed')[0].work.path, cwd)
})

test('a limit too long for a timer does not fire at once', async (t) => {
  for (const staleActiveSec of [Infinity, 1e9]) {
    const s = setup(t, 'x')
    await s.run(() => new Promise((r) => setTimeout(r, 50, { ok: true })), { staleActiveSec })
    assert.equal(s.task('x').status, 'concluida')
  }
})

test('a task that answers just before the limit is never called timed out', async (t) => {
  const s = setup(t, 'quick', 'slow')
  await s.run((task) => new Promise((r) => setTimeout(r, task.id === 'quick' ? 700 : 900, { ok: true })), { capacity: { a: 2 }, wip: 2, staleActiveSec: 1 })
  assert.deepEqual([s.task('slow').status, s.events('task_triaged').length], ['concluida', 0])
})
