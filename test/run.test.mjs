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
  assert.match(why({ tasks: [{ id: 'a', prompt: 'x', dependsOn: ['b'] }] }), /not supported yet/)
  assert.match(why({ tasks: [{ id: 'a', prompt: 'x', promt: 1 }] }), /unknown field promt/)
  assert.match(why({ minutes: 0 }), /minutes must be/)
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
  assert.match(r.stdout, /DONE {3}good\n +changed no files/)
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

for (const signal of ['SIGINT', 'SIGHUP']) test(`stopping it also stops the tools it started: ${signal}`, async (t) => {
  const p = project(t, 'sleep 60 & echo $! > ../../pid; wait', [{ id: 'a', prompt: 'x' }, { id: 'b', prompt: 'x' }], { capacity: 1 })
  const child = spawn(process.execPath, [CLI, 'run', p.file, '--yes'], { cwd: p.repo })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  const ended = new Promise((done) => child.once('exit', done))
  const pid = () => { const r = spawnSync('sh', ['-c', `cat ${p.runs}/*/pid`], { encoding: 'utf8' }); return Number(r.stdout) }
  for (let i = 0; i < 200 && !pid(); i++) await new Promise((r) => setTimeout(r, 25))
  const sleeper = pid()
  child.kill(signal)
  assert.equal(await ended, 1)
  assert.match(out, /FAILED a: stopped by you/)
  assert.doesNotMatch(out, /started {2}b/)
  await new Promise((r) => setTimeout(r, 100))
  assert.throws(() => process.kill(sleeper, 0), /ESRCH/)
})
