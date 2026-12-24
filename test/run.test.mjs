import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { planRun } from '../src/run.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const has = { find: (bin) => `/bin/${bin}` }
const ok = { tools: { claude: {} }, tasks: [{ id: 'a', prompt: 'do it' }] }

test('a task file is checked before anything runs', () => {
  assert.deepEqual(planRun(ok, has).tasks[0], { id: 'a', title: 'a', prompt: 'do it', kind: 'code', effort: 'M' })
  const why = (over) => planRun({ ...ok, ...over }, has).errors.join('\n')
  assert.match(why({ tools: {} }), /at least one AI tool/)
  assert.match(why({ tools: { mine: {} } }), /needs "bin" and "args"/)
  assert.match(why({ tools: { mine: { bin: 'x', args: ['go'] } } }), /\{prompt\}/)
  assert.match(why({ tools: { claude: { enabled: false } } }), /every tool is disabled/)
  assert.match(why({ tools: { gemini: { bin: 'g', args: ['{prompt}'] } } }), /none of the tools takes "code"/)
  assert.match(why({ tasks: [] }), /at least one task/)
  assert.match(why({ tasks: [{ id: 'a', prompt: 'x' }, { id: 'A', prompt: 'y' }] }), /used twice/)
  assert.match(why({ tasks: [{ id: '../a', prompt: 'x' }] }), /id must be/)
  const deps = (map) => ({ tasks: Object.entries(map).map(([id, dependsOn]) => ({ id, prompt: 'x', dependsOn })) })
  assert.equal(why(deps({ a: ['b'] })), 'a: depends on b, not in this file')
  assert.equal(why(deps({ a: ['a'] })), 'a: depends on itself')
  assert.match(why(deps({ a: 'b', b: [] })), /dependsOn must list ids/)
  assert.equal(why(deps({ x: ['a'], a: ['b'], b: ['c'], c: ['a'] })), 'these tasks wait on each other in a circle: a -> b -> c -> a')
  assert.deepEqual(planRun({ ...ok, ...deps({ c: ['b', 'a', 'b'], b: ['a'], a: [] }) }, has).tasks.map((x) => [x.id, x.dependsOn]), [['a', undefined], ['b', ['a']], ['c', ['b', 'a']]])
  assert.match(why({ tasks: [{ id: 'a', prompt: 'x', promt: 1 }] }), /unknown field promt/)
  assert.match(why({ minutes: 0 }), /minutes must be/)
  const whyTask = (over) => why({ tasks: [{ id: 'a', prompt: 'x', ...over }] })
  for (const check of ['npm test', [], [''], ['npm', 1], null]) assert.match(whyTask({ check }), /check must list a program/)
  assert.match(planRun({ ...ok, tasks: [{ id: 'a', prompt: 'x', check: ['nope'] }] }, { find: (bin) => bin === 'nope' ? null : bin }).errors[0], /check program "nope" was not found/)
  for (const files of ['src/', null]) assert.match(whyTask({ files }), /files must list/)
  assert.match(whyTask({ files: ['../x'] }), /files entry "\.\.\/x" must be/)
  assert.match(whyTask({ files: ['src/*'] }), /must not use wildcards/)
  assert.match(planRun(ok, { find: () => null }).errors[0], /"claude" was not found/)
  assert.equal(planRun(null).ok, false)
  assert.deepEqual(planRun(ok, has).tools[0].args.slice(-2), ['--', '{prompt}'], 'a prompt may start with "-"')
})

function project(t, script, tasks, over = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tm-run-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'app')
  mkdirSync(repo)
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout
  git('init', '-q')
  git('config', 'user.email', 'turnmesh@local')
  git('config', 'user.name', 'TurnMesh')
  writeFileSync(join(repo, 'app.txt'), 'original\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  const tool = join(dir, 'tool')
  writeFileSync(tool, `#!/bin/sh\n${script}\n`)
  chmodSync(tool, 0o755)
  const file = join(dir, 'tasks.json')
  writeFileSync(file, JSON.stringify({ tools: { claude: { bin: tool, args: ['{prompt}'], ...over } }, tasks }))
  const run = (...args) => spawnSync(process.execPath, [CLI, 'run', file, ...args], { cwd: repo, encoding: 'utf8' })
  return { dir, repo, git, file, run, runs: join(dir, 'app-turnmesh') }
}

test('nothing a tool left behind outlives its task', async (t) => {
  const p = project(t, 'sleep 60 & echo $! > ../../pid', [{ id: 'a', prompt: 'x' }])
  const r = p.run('--yes')
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const pid = Number(readFileSync(join(r.stdout.match(/Log: (.+)\/events\.jsonl/)[1], 'pid'), 'utf8'))
  await new Promise((done) => setTimeout(done, 100))
  assert.throws(() => process.kill(pid, 0), /ESRCH/)
})

test('without --yes it only shows the plan', (t) => {
  const p = project(t, 'echo changed > app.txt', [{ id: 'a', prompt: 'x' }])
  const r = p.run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /Nothing was started/)
  assert.equal(existsSync(p.runs), false)
  assert.equal(p.git('branch', '--list', 'turnmesh/*'), '')
})

test('tasks run at once, each in its own copy, and the project stays as it was', (t) => {
  // Each task waits until it sees the other one running.
  const p = project(t, 'touch "../../$1.up"; i=0; while [ ! -e "../../a.up" ] || [ ! -e "../../b.up" ]; do sleep 0.05; i=$((i+1)); [ $i -gt 200 ] && exit 3; done; echo "$1" > app.txt; echo "said $1"',
    [{ id: 'one', prompt: 'a' }, { id: 'two', prompt: 'b' }])
  writeFileSync(join(p.repo, 'mine.txt'), 'uncommitted')
  const r = p.run('--yes')
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /uncommitted changes are not included/)
  const folders = [...r.stdout.matchAll(/changes in (.+)/g)].map((m) => m[1])
  assert.deepEqual(folders.map((f) => readFileSync(join(f, 'app.txt'), 'utf8')), ['a\n', 'b\n'])
  assert.deepEqual([...r.stdout.matchAll(/what it said: (.+)/g)].map((m) => readFileSync(m[1], 'utf8')), ['said a\n', 'said b\n'])
  assert.equal(readFileSync(join(p.repo, 'app.txt'), 'utf8'), 'original\n')
  assert.equal(p.git('status', '--porcelain'), '?? mine.txt\n')
})

test('every task gets the planned commit and an environment that names its own folder', (t) => {
  // The first task moves the project on, as a user would; the second must not notice.
  const p = project(t, '[ "$1" = a ] && (cd ../../../../app && git commit -q --amend -m later); git rev-parse HEAD; printenv PWD; printenv GIT_DIR; true', [{ id: 'one', prompt: 'a' }, { id: 'constructor', prompt: 'b' }], { capacity: 1 })
  const start = p.git('rev-parse', 'HEAD').trim()
  const input = JSON.parse(readFileSync(p.file, 'utf8'))
  writeFileSync(p.file, JSON.stringify({ ...input, tools: { claude: { ...input.tools.claude, bin: 'tool' } } }))
  writeFileSync(join(p.repo, 'staged.txt'), 'x')
  p.git('add', 'staged.txt')
  const r = spawnSync(process.execPath, [CLI, 'run', p.file, '--yes'], { cwd: p.repo, encoding: 'utf8', env: { ...process.env, PATH: `..:${process.env.PATH}`, PWD: p.repo, GIT_INDEX_FILE: join(p.repo, '.git', 'index') } })
  assert.notEqual(p.git('rev-parse', 'HEAD').trim(), start)
  assert.match(p.git('show', '--stat', 'HEAD'), /staged\.txt/, 'what the user staged stayed staged')
  assert.equal(r.stdout.match(/changed no files/g)?.length, 2, r.stdout + r.stderr)
  const said = [...r.stdout.matchAll(/what it said: (.+)/g)].map((m) => readFileSync(m[1], 'utf8').trim().split('\n'))
  assert.deepEqual(said.map((s) => s[0]), [start, start], r.stdout + r.stderr)
  assert.deepEqual(said.map((s) => s[1].split('/').at(-1)), ['one-a1', 'constructor-a1'])
  assert.deepEqual(said.map((s) => s.length), [2, 2])
})

test('a failure says why, does not stop the others, and is not repeated', (t) => {
  const p = project(t, 'echo x >> ../../calls; [ "$1" = bad ] && { echo "no such model"; exit 2; }; exit 0', [{ id: 'bad', prompt: 'bad' }, { id: 'good', prompt: 'good' }])
  const r = p.run('--yes')
  assert.equal(r.status, 1)
  assert.match(r.stdout, /FAILED bad: .*no such model/)
  assert.match(r.stdout, /DONE {3}good\n +changed no files\n +not checked: no "check" command, no "files" list\n/)
  const [run] = [r.stdout.match(/Log: (.+)\/events\.jsonl/)[1]]
  assert.equal(readFileSync(join(run, 'calls'), 'utf8'), 'x\nx\n')
})

test('a tool out of quota gets no more work', (t) => {
  const p = project(t, 'echo x >> ../../calls; echo "You hit your 5-hour limit"; exit 1', [{ id: 'a', prompt: 'x' }, { id: 'b', prompt: 'x' }], { capacity: 1 })
  const r = p.run('--yes')
  assert.equal(r.status, 1)
  assert.match(r.stdout, /FAILED a: .*5-hour limit[\s\S]*FAILED b: it was never started/)
  assert.equal(readFileSync(join(r.stdout.match(/Log: (.+)\/events\.jsonl/)[1], 'calls'), 'utf8'), 'x\n')
})

const checked = (r, id) => {
  const log = r.stdout.match(/Log: (.+)/)[1]
  const events = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((e) => e.taskId === id)
  return { ...events.find((e) => e.type === 'task_checked'), runs: events.filter((e) => e.type === 'task_dispatched').length, closed: events.some((e) => e.type === 'task_completed') }
}

test('a check runs in the task folder, and files it creates are not counted', (t) => {
  const p = project(t, '[ "$1" = idle ] || echo new > app.txt', [
    { id: 'good', prompt: 'x', check: ['sh', '-c', 'cat app.txt; touch report.txt'], files: ['app.txt'] },
    { id: 'idle', prompt: 'idle', check: ['touch', 'report.txt'], files: [] }
  ])
  const r = p.run('--yes')
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /DONE {3}good\n +changes in .+\n.+\n +check passed\n.+\n +changed outside its list: nothing\n/)
  assert.match(r.stdout, /DONE {3}idle\n +left by the check in .+\n.+\n +changed no files\n/)
  assert.doesNotMatch(r.stdout, /not checked/)
  assert.equal(readFileSync(r.stdout.match(/what the check said: (.+)/)[1], 'utf8'), 'new\n')
})

test('a failed check keeps the work and does not run the task again', (t) => {
  // The first two would start a tool again if the tool itself had ended this way.
  const p = project(t, 'echo new > app.txt', [
    { id: 'killed', prompt: 'x', check: ['sh', '-c', 'kill -9 $$'] },
    { id: 'quota', prompt: 'x', check: ['sh', '-c', 'echo rate limit; exit 1'] },
    { id: 'missing', prompt: 'x', check: ['./nope'] }
  ])
  const r = p.run('--yes')
  assert.equal(r.status, 1)
  for (const [id, why] of [['killed', /killed by SIGKILL/], ['quota', /ended with status 1/], ['missing', /could not start/]]) {
    const { runs, closed, check } = checked(r, id)
    assert.deepEqual([runs, closed], [1, false], id)
    assert.match(check.error, why)
  }
  assert.equal(r.stdout.match(/FAILED \w+: its result did not pass/g).length, 3, r.stdout)
  assert.deepEqual([...r.stdout.matchAll(/changes in (.+)/g)].map((m) => readFileSync(join(m[1], 'app.txt'), 'utf8')), ['new\n', 'new\n', 'new\n'])
})

test('work left by an earlier try is not blamed on the check', (t) => {
  const p = project(t, '[ -e ../../once ] && exit 0; touch ../../once; echo new > app.txt; echo "You hit your 5-hour limit"; exit 1', [{ id: 'a', prompt: 'x', check: ['touch', 'report.txt'] }])
  const input = JSON.parse(readFileSync(p.file, 'utf8'))
  writeFileSync(p.file, JSON.stringify({ ...input, tools: { ...input.tools, grok: input.tools.claude } }))
  const r = p.run('--yes')
  assert.equal(checked(r, 'a').runs, 2, r.stdout + r.stderr)
  assert.match(r.stdout, /DONE {3}a\n +changes in .+-a1\n.+\n +left by the check in .+-a2\n/)
  assert.doesNotMatch(r.stdout, /changed no files/)
})

test('every kind of change outside the list is reported', (t) => {
  const p = project(t, `case "$1" in
    commit) echo 1 > in.txt; echo 1 > out.txt; git add -A; git commit -qm x;;
    parked) git checkout -qb side; echo 1 > out.txt; git add out.txt; git commit -qm x; git checkout -q -;;
    amended) echo 1 > out.txt; echo 1 > in.txt; git add -A; git commit -qm first; git rm -q --cached out.txt; rm out.txt; git commit -q --amend -m x;;
    looked) git checkout -q --detach other; git checkout -q -;;
    undone) echo 1 > app.txt; git commit -qam x; git checkout -q HEAD~1 -- app.txt;;
    edit) echo 1 > app.txt;;
    new) mkdir d; echo 1 > "d/é x.txt";;
    rename) git mv app.txt in.txt;;
    delete) rm app.txt;;
    nogit) rm .git;;
    fine) echo 1 > in.txt;; esac`,
  ['commit', 'parked', 'amended', 'looked', 'undone', 'edit', 'new', 'rename', 'delete', 'nogit', 'fine'].map((id) => ({ id, prompt: id, files: ['in.txt'] })), { capacity: 4 })
  p.git('checkout', '-qb', 'other')
  writeFileSync(join(p.repo, 'theirs.txt'), 'x')
  p.git('add', '-A')
  p.git('commit', '-qm', 'theirs')
  p.git('checkout', '-q', '-')
  const r = p.run('--yes')
  assert.equal(r.status, 1)
  const outside = { commit: ['out.txt'], parked: ['out.txt'], amended: [], looked: [], undone: ['app.txt'], edit: ['app.txt'], new: ['d/é x.txt'], rename: ['app.txt'], delete: ['app.txt'], nogit: null, fine: [] }
  for (const [id, files] of Object.entries(outside)) {
    assert.deepEqual(checked(r, id).outside, files, id)
    assert.equal(checked(r, id).closed, files?.length === 0, id)
  }
  assert.match(r.stdout, /changed outside its list: "out\.txt"/)
  assert.match(r.stdout, /could not be read/)
  assert.match(r.stdout, /DONE {3}fine[\s\S]*not checked: no "check" command\n/)
})

test('a check has a time limit, and what it left behind ends with it', async (t) => {
  const check = (id, then) => ['sh', '-c', `sleep 60 & echo $! > ../../${id}; ${then}`]
  const p = project(t, 'true', [{ id: 'slow', prompt: 'x', check: check('slow', 'wait') }, { id: 'left', prompt: 'x', check: check('left', 'true') }])
  writeFileSync(p.file, JSON.stringify({ ...JSON.parse(readFileSync(p.file, 'utf8')), minutes: 0.03 }))
  const r = p.run('--yes')
  assert.match(checked(r, 'slow').check.error, /^timeout/)
  assert.equal(checked(r, 'left').closed, true)
  await new Promise((done) => setTimeout(done, 100))
  const run = r.stdout.match(/Log: (.+)\/events\.jsonl/)[1]
  for (const id of ['slow', 'left']) assert.throws(() => process.kill(Number(readFileSync(join(run, id), 'utf8')), 0), /ESRCH/)
})

const contract = { doneCriteria: [{ id: 'C1', text: 'It greets' }, { id: 'C2', text: 'It is tested' }], writeScope: ['app.txt', 'test/'], size: { files: 2, lines: 40 } }
const story = (id, over) => ({ id, title: `Story ${id}`, kind: 'bug', effort: 'S', status: 'pronta', dependsOn: [], contract, ...over })

test('a story becomes a task, and one that cannot be admitted is refused', () => {
  const stories = [
    story('S-1', { evidence: 'Users asked', dependsOn: ['S-2'] }), story('S-2', { status: 'concluida' }), story('S-3', { status: 'bloqueada' }),
    story('S-4', { contract: undefined }), story('S-5', { contract: { ...contract, size: { files: 2 } } }),
    story('S-6', { contract: { ...contract, size: { files: 2, lines: 9000 } } }), story('S-7', { dependsOn: ['S-1', 'S-2', 'gone'] }),
    story('S-10', { dependsOn: ['S-1', 'S-2'] }), story('S-8', { kind: 'research', contract: { ...contract, writeScope: [] } })
  ]
  const plan = (...tasks) => planRun({ ...ok, tasks }, { ...has, roadmap: () => ({ stories }) })
  assert.deepEqual(plan({ story: 'S-1', check: ['npm', 'test'], notes: 'Be brief' }).tasks, [{
    id: 'S-1', title: 'Story S-1', kind: 'code', effort: 'S', check: ['npm', 'test'], files: ['app.txt', 'test/'],
    prompt: 'Story S-1\n\nDone means:\n- It greets\n- It is tested\n\nYou may change only: app.txt, test/. Keep the whole change, tests included, within 2 files and 40 lines, added plus removed.\n\nEvidence: Users asked\n\nBe brief'
  }])
  const [free] = plan({ story: 'S-8' }).tasks
  assert.deepEqual([free.kind, free.files], ['research', []])
  assert.match(free.prompt, /Do not change any file/)
  for (const [id, why] of [
    ['S-9', /^S-9: is not in roadmap/], ['S-2', /already done/], ['S-3', /is bloqueada, not ready/], ['S-4', /has no contract/],
    ['S-5', /incomplete contract: size\.lines/], ['S-6', /too large: lines: declared 9000, limit 500/], ['S-7', /waits on S-1, gone, not done/]
  ]) {
    const { errors } = plan({ story: id }, { id: 'other', prompt: 'x' })
    assert.equal(errors.length, 1, id)
    assert.match(errors[0], why)
  }
  assert.deepEqual(plan({ story: 'S-10' }, { story: 'S-1' }).tasks.map((x) => [x.id, x.dependsOn]), [['S-1', undefined], ['S-10', ['S-1']]])
  assert.match(plan({ story: 'S-10' }, { id: 'S-1', prompt: 'x' }).errors[0], /waits on S-1, not done/, 'a task that only shares the name')
  assert.match(plan({ story: 'S-1', prompt: 'x' }).errors[0], /may only add check and notes, not prompt/)
  assert.match(plan({ story: 'S-1', notes: 1 }).errors[0], /notes must be text/)
  assert.match(plan({ story: 'S-1', check: 'npm test' }).errors[0], /check must list/)
  assert.match(plan({ story: 'S-1' }, { story: 'S-1' }).errors[0], /used twice/)
})

test('stories are read from the last commit, and overlapping ones still run', (t) => {
  const p = project(t, 'echo "$1"; echo new > app.txt', [{ story: 'S-1' }, { story: 'S-2' }])
  const commit = (text) => { writeFileSync(join(p.repo, 'roadmap.json'), text); p.git('add', '-A'); p.git('commit', '-qm', 'roadmap') }
  const refused = (why) => {
    const r = p.run('--yes')
    assert.equal(r.status, 1)
    assert.match(r.stderr, why)
    assert.equal(r.stderr.trim().split('\n').length, 2, r.stderr)
    assert.equal(existsSync(p.runs), false)
  }
  refused(/no roadmap\.json/)
  commit('{\n"stories": [\noops')
  refused(/not valid JSON/)
  commit('{}')
  refused(/no list of stories/)
  commit(JSON.stringify({ stories: [story('S-1'), story('S-2')] }))
  writeFileSync(join(p.repo, 'roadmap.json'), 'an edit that is not committed')
  const r = p.run('--yes')
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /Note: S-1 and S-2 may change the same files/)
  assert.match(readFileSync(r.stdout.match(/what it said: (.+)/)[1], 'utf8'), /^Story S-1\n\nDone means:\n- It greets/)
})

for (const [signal, during] of [['SIGINT', 'tool'], ['SIGHUP', 'tool'], ['SIGINT', 'check']]) test(`stopping it also stops what it started: ${signal} during the ${during}`, async (t) => {
  const wait = 'sleep 60 & echo $! > ../../pid; wait'
  const p = project(t, during === 'tool' ? wait : 'true', [{ id: 'a', prompt: 'x', check: ['sh', '-c', wait] }, { id: 'b', prompt: 'x' }, { id: 'c', prompt: 'x', dependsOn: ['a'] }], { capacity: 1 })
  const child = spawn(process.execPath, [CLI, 'run', p.file, '--yes'], { cwd: p.repo })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  const ended = new Promise((done) => child.once('exit', done))
  const pid = () => { const r = spawnSync('sh', ['-c', `cat ${p.runs}/*/pid`], { encoding: 'utf8' }); return Number(r.stdout) }
  for (let i = 0; i < 200 && !pid(); i++) await new Promise((r) => setTimeout(r, 25))
  const sleeper = pid()
  child.kill(signal)
  assert.equal(await ended, 1)
  assert.match(out, /FAILED a: stopped by you[\s\S]*FAILED c: it was not started, because a was stopped\n/)
  assert.doesNotMatch(out, /started {2}b/)
  await new Promise((r) => setTimeout(r, 100))
  assert.throws(() => process.kill(sleeper, 0), /ESRCH/)
})

test('a task starts from the combined work of the tasks it depends on', (t) => {
  const p = project(t, `case "$1" in
    edits) echo edited > app.txt; echo new > "new é.txt"; echo own > .gitignore; echo x > own;;
    commits) git checkout -qb side; echo 1 > one.txt; git add -A; git commit -qm one; echo 2 > two.txt;;
    idle) cat app.txt one.txt;;
    last) cat app.txt "new é.txt" one.txt two.txt; ls; echo mine > last.txt;; esac`, [
    { id: 'last', prompt: 'last', dependsOn: ['idle', 'edits'], files: ['last.txt'] },
    { id: 'idle', prompt: 'idle', dependsOn: ['edits', 'commits'], files: [] },
    { id: 'edits', prompt: 'edits', files: ['app.txt', 'new é.txt', '.gitignore'], check: ['sh', '-c', 'git diff --quiet && exit 1; touch report.txt'] },
    { id: 'commits', prompt: 'commits' }
  ])
  // The project has no author, a hook that refuses and a setting that forbids merges. Tools bring their own author.
  for (const key of ['user.name', 'user.email']) p.git('config', '--unset', key)
  p.git('config', 'merge.ff', 'only')
  for (const hook of ['pre-commit', 'pre-merge-commit']) writeFileSync(join(p.repo, '.git', 'hooks', hook), '#!/bin/sh\n[ -n "$GIT_AUTHOR_NAME" ]\n', { mode: 0o755 })
  const tool = join(p.dir, 'tool')
  writeFileSync(tool, readFileSync(tool, 'utf8').replace('\n', '\nexport GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t\n'))
  const before = [p.git('rev-parse', 'HEAD'), p.git('branch', '--show-current')]
  assert.match(p.run().stdout, /Task: idle: idle\n +starts after, and from the work of: edits, commits\n[\s\S]*Task: last/)
  const r = spawnSync(process.execPath, [CLI, 'run', p.file, '--yes'], { cwd: p.repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const said = (id) => readFileSync(join(r.stdout.match(/Log: (.+)\/events\.jsonl/)[1], `${id}-1.log`), 'utf8')
  assert.equal(said('idle'), 'edited\n1\n')
  assert.equal(said('last'), 'edited\nnew\n1\n2\napp.txt\nnew é.txt\none.txt\ntwo.txt\n', 'nothing ignored, nothing the check made')
  assert.deepEqual([checked(r, 'idle').changed, checked(r, 'last').changed], [0, 1])
  assert.match(r.stdout, /DONE {3}idle\n +changed no files/)
  assert.equal(p.git('log', '-1', '--format=%an %ae', 'turnmesh/edits-a1'), 'TurnMesh turnmesh@local\n')
  assert.deepEqual([p.git('rev-parse', 'HEAD'), p.git('branch', '--show-current')], before)
  assert.equal(p.git('status', '--porcelain'), '')
})

test('a task is not started when one it depends on did not end well', (t) => {
  const p = project(t, `echo x > "$1.txt"; case "$1" in
    bad) exit 2;;
    nested) git init -q sub; echo x > sub/x; git -C sub add x; git -C sub -c user.name=t -c user.email=t commit -qm x;;
    parked) git checkout -qb parked; git add -A; git commit -qm x; git checkout -q -;; esac`, [
    { id: 'bad', prompt: 'bad' }, { id: 'unchecked', prompt: 'unchecked', check: ['false'] }, { id: 'nested', prompt: 'nested' }, { id: 'parked', prompt: 'parked' },
    { id: 'b', prompt: 'b', dependsOn: ['bad', 'unchecked'] }, { id: 'c', prompt: 'c', dependsOn: ['b'] }, { id: 'd', prompt: 'd', dependsOn: ['nested', 'parked'] }
  ])
  const r = p.run('--yes')
  assert.equal(r.status, 1)
  assert.match(r.stdout, /FAILED b: it was not started, because bad failed and unchecked failed\n/)
  assert.match(r.stdout, /FAILED c: it was not started, because b was not started\n/)
  assert.match(r.stdout, /FAILED nested: .*another git project inside its folder\n +changes in (.+)/)
  assert.match(r.stdout, /FAILED parked: .*commits on another branch\n/)
  assert.doesNotMatch(r.stdout, /started {2}[bcd] /)
  for (const id of ['bad', 'unchecked', 'nested']) assert.ok(existsSync(join(p.runs, r.stdout.match(/app-turnmesh\/([^/]+)/)[1], 'work', `${id}-a1`, `${id}.txt`)), id)
})

test('work that does not merge cleanly stops the task, names both and leaves nothing half done', (t) => {
  // The names must not be read as a reason to try again.
  const p = project(t, 'echo "$PWD" > "$1"', [
    { id: 'fine', prompt: 'other.txt' }, { id: 'rate-limit', prompt: 'app.txt' }, { id: 'quota', prompt: 'app.txt' }, { id: 'both', prompt: 'x', dependsOn: ['fine', 'rate-limit', 'quota'] }
  ])
  const r = p.run('--yes')
  assert.equal(r.status, 1)
  assert.match(r.stdout, /FAILED both: the work of rate-limit and quota does not merge cleanly\n/)
  assert.doesNotMatch(r.stdout, /started {2}both/)
  assert.equal(checked(r, 'both').runs, 1)
  assert.equal(p.git('branch', '--list', '--format=%(refname:short)', 'turnmesh/*'), 'turnmesh/fine-a1\nturnmesh/quota-a1\nturnmesh/rate-limit-a1\n')
  assert.equal(p.git('worktree', 'list').trim().split('\n').length, 1)
  assert.equal(p.git('status', '--porcelain'), '')
})
