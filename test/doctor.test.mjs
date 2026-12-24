import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diagnose, formatDoctor, quote } from '../src/doctor.mjs'
import { runDoctor } from '../src/sdlc.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))

/** A made-up machine: no real tool is looked for or started. */
function machine({ tools = ['git'], files = {}, project = { ok: true, top: '/work/app', dirty: false }, log, ...rest } = {}) {
  const all = { '/tm/package.json': '{"engines":{"node":">=20"}}', ...files }
  return diagnose({
    find: (name) => tools.includes(name) ? `/bin/${name}` : null,
    version: (path) => `${path.slice(5)} version 1`,
    read: (file) => all[file.startsWith('/') ? file : `/work/app/${file}`] ?? null,
    exists: (path) => path in all,
    project: () => project,
    nodeVersion: 'v22.1.0',
    platform: 'linux',
    env: { HOME: '/srv/u' },
    cwd: '/work/app',
    root: '/tm',
    self: 'turnmesh',
    ...rest
  }, { log })
}
const named = (items, name) => items.find((i) => i.name === name)
const everything = (r) => [...r.core, ...r.harnesses, ...r.accounts, r.events, ...r.optional]
const logOf = (text) => machine({ files: { '/work/app/events.jsonl': text } }).events
const line = (event) => `${JSON.stringify(event)}\n`
const added = line({ seq: 1, at: '2026-12-24T10:00:00Z', type: 'task_added', task: { id: 'a' } })

test('nothing installed but git: fine, and the next step is init, which needs no AI tool', () => {
  const r = machine()
  assert.equal(r.ok, true)
  assert.deepEqual(r.harnesses.map((h) => h.found), [false, false, false, false, null])
  assert.deepEqual(r.accounts, [])
  assert.equal(r.next.step, 'init')
  assert.equal(named(r.optional, 'gh').state, 'missing')
  for (const i of everything(r)) assert.equal('do' in i, i.state !== 'ok', `${i.name} ${i.state}`)
  assert.match(formatDoctor(r), /no AI tool found[\s\S]*Next: turnmesh init[\s\S]*turnmesh demo/)
})

test('only Node and git can make it fail', () => {
  for (const r of [machine({ tools: [] }), machine({ nodeVersion: 'v18.0.0' }), machine({ version: () => null })]) {
    assert.equal(r.ok, false)
    assert.equal(r.next.step, 'fix')
  }
  assert.match(named(machine({ nodeVersion: 'v18.0.0' }).core, 'node').do, /Node\.js 20 or newer/)
  assert.equal(named(machine({ tools: [] }).core, 'project').state, 'unknown')
  assert.equal(named(machine({ files: { '/tm/package.json': '{' } }).core, 'node').state, 'unknown')
})

test('a folder without a repository or commit says how to get one', () => {
  const none = { error: '/x is not inside a git project', gitError: 'fatal: not a git repository (or any of the parent directories): .git' }
  for (const [found, command] of [[none, /git init/], [{ error: 'the project has no commit yet' }, /^`git add/]]) {
    const r = machine({ tools: ['git', 'claude'], project: { ok: false, ...found } })
    assert.equal(r.ok, true)
    assert.match(named(r.core, 'project').do, command)
    assert.equal(r.next.step, 'project')
  }
})

test('any other refusal by git is shown, and `git init` is not suggested', () => {
  for (const gitError of ["fatal: detected dubious ownership in repository at '/x'\nmore", 'fatal: not a git repository: /gone/.git/worktrees/x']) {
    const r = machine({ tools: ['git', 'claude'], project: { ok: false, error: '/x is not inside a git project', gitError } })
    const project = named(r.core, 'project')
    assert.ok(project.detail.endsWith(gitError.split('\n')[0]))
    assert.match(project.do, /^run `git status`/)
    assert.equal(/safe\.directory/.test(project.do), gitError.includes('dubious'))
    assert.doesNotMatch(formatDoctor(r), /git init/)
  }
})

test('outside a repository, git itself gives the reason', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.match(named(runDoctor({ cwd: dir }).core, 'project').do, /git init/)
  writeFileSync(join(dir, '.git'), 'gitdir: /nowhere\n')
  assert.match(named(runDoctor({ cwd: dir }).core, 'project').do, /^run `git status`/)
})

test('each tool is found or not, with its command, unmeasured quota and unknown account', () => {
  const r = machine({ tools: ['git', 'claude', 'grok', 'codex'], platform: 'darwin', files: { '/srv/u/Applications/Antigravity.app': '' } })
  const of = (name) => named(r.harnesses, name)
  assert.deepEqual([of('claude').state, of('claude').command], ['ok', 'built in'])
  assert.match(of('grok').do, /"bin" and "args"/)
  for (const h of r.harnesses) assert.equal(h.telemetry.measured, false, h.name)
  assert.deepEqual([of('claude').telemetry.source, of('grok').telemetry.source, of('codex').telemetry.source], ['`/usage` inside claude', '`grok usage --json`', null])
  assert.match(formatDoctor(r), /quota: unmeasured \(you can see it with `\/usage` inside claude\)/)
  assert.equal(formatDoctor(machine()).match(/quota: unmeasured/g).length, 5)
  assert.deepEqual(r.accounts.slice(0, 3).map((a) => a.do), ['to check, run `claude auth status`', 'to check, run `grok usage --json`', 'to check, run `codex login status`'])
  assert.equal(of('gemini').state, 'missing')
  assert.match(of('antigravity').do, /only through a bridge you supply/)
  assert.deepEqual(r.accounts.map((a) => [a.name, a.state]), ['claude', 'grok', 'codex', 'antigravity'].map((n) => [n, 'unknown']))
  assert.equal(named(machine({ platform: 'darwin' }).harnesses, 'antigravity').state, 'missing')
})

test('the next step follows from the facts', () => {
  const tools = ['git', 'claude']
  const tasks = { '/work/app/tasks.json': '{"tools":{"claude":{}}}' }
  const ran = { ...tasks, '/work/app-turnmesh': '' }
  assert.equal(machine({ tools }).next.step, 'init')
  assert.equal(machine({ tools, files: tasks }).next.step, 'run')
  assert.match(machine({ tools: [...tools, 'grok'], files: ran }).next.command, /add "grok"/)
  assert.match(machine({ tools, files: ran }).next.command, /install another/)
  const noArgs = { ...ran, '/work/app/tasks.json': '{"tools":{"grok":{"bin":"grok"}}}' }
  assert.match(machine({ tools: [...tools, 'grok'], files: noArgs }).next.command, /give "grok".*\{prompt\}/, '`run` refuses a tool without args')
  const onlyGrok = { ...ran, '/work/app/tasks.json': '{"tools":{"grok":{"bin":"grok","args":["-p","{prompt}"]}}}' }
  assert.equal(machine({ tools: [...tools, 'grok'], files: onlyGrok }).next.command, 'add "claude" to "tools" in tasks.json')
  const both = { ...ran, '/work/app/tasks.json': '{"tools":{"claude":{},"grok":{"bin":"grok","args":["-p","{prompt}"]}}}' }
  assert.equal(machine({ tools: [...tools, 'grok'], files: both }).next.step, 'run')
  assert.equal(machine({ tools, files: { '/work/app/tasks.json': '{' } }).next.step, 'run')
  // A task file may name its own tool; a tool without a built-in command cannot start `init`.
  const own = { '/work/app/tasks.json': '{"tools":{"mine":{"bin":"my-ai","args":["{prompt}"]},"claude":{"enabled":false}}}' }
  assert.equal(machine({ tools: ['git', 'my-ai'], files: own }).next.step, 'run')
  for (const [files, command] of [[tasks, /install `claude`/], [own, /install `my-ai`/], [{ '/work/app/tasks.json': '{"tools":{"grok":{}}}' }, /a "bin" and "args"/]]) {
    const { next } = machine({ files })
    assert.equal(next.step, 'tool')
    assert.match(next.command, command)
  }
  assert.equal(machine({ tools: ['git', 'grok'] }).next.step, 'init')
  assert.equal(machine({ tools, project: { ok: true, top: '/tm' } }).next.step, 'demo')
  assert.equal(machine({ tools, platform: 'win32', root: 'C:\\Tm', project: { ok: true, top: 'c:/tm' } }).next.step, 'demo')
})

test('the event log: absent, good, torn, damaged, unreadable or not replaying', () => {
  assert.deepEqual([machine().events.state, machine().events.do], ['ok', undefined])
  const good = logOf(added)
  assert.deepEqual([good.state, good.events, good.last, good.replays], ['ok', 1, '2026-12-24T10:00:00.000Z', true])
  const torn = logOf(`${added}{"seq":2,"ty`)
  assert.deepEqual([torn.state, torn.events, torn.torn, torn.damaged], ['attention', 1, true, 0])
  const damaged = logOf(`nonsense\n${added}`)
  assert.deepEqual([damaged.state, damaged.damaged, damaged.torn], ['attention', 1, false])
  const broken = logOf(line({ type: 'task_added', at: 'secret-token' }))
  assert.deepEqual([broken.state, broken.replays, broken.last], ['problem', false, null])
  assert.doesNotMatch(JSON.stringify(broken), /secret-token/)
  assert.equal(machine({ log: 'typo.jsonl' }).events.state, 'problem')
  const unreadable = machine({ read: () => { throw Object.assign(new Error('secret'), { code: 'EACCES' }) } })
  assert.match(unreadable.events.detail, /could not be read \(EACCES\)/)
  for (const e of [torn, damaged, broken]) assert.match(e.do, /turnmesh (events|replay) events\.jsonl/)
})

test('the text keeps home paths short and says what the JSON says', () => {
  const r = machine({ find: (name) => ['git', 'claude'].includes(name) ? `/srv/u/bin/${name}` : null, version: () => 'git version 1' })
  const text = formatDoctor(r, { home: '/srv/u' })
  assert.match(text, /claude: found at ~\/bin\/claude/)
  for (const i of everything(r)) {
    assert.ok(text.includes(`${i.name}: `), i.name)
    if (i.do) assert.ok(text.includes(`do: ${i.do}`), i.name)
  }
})

test('a suggested command is quoted for the system it runs on', () => {
  assert.equal(quote('src\\cli.mjs', 'win32'), '"src\\cli.mjs"')
  assert.equal(quote('C:\\My Files\\cli.mjs', 'win32'), '"C:\\My Files\\cli.mjs"')
  assert.equal(quote("my app's/cli.mjs", 'linux'), "'my app'\\''s/cli.mjs'")
  assert.equal(quote('src/cli.mjs', 'linux'), 'src/cli.mjs')
  const r = machine({ platform: 'win32', files: { '/work/app/my log': 'x\n' }, log: 'my log' })
  assert.match(r.events.do, /events "my log"/)
})

test('home is shortened only where a path starts', () => {
  const at = { claude: '/srv/root/bin/claude', grok: '/root/bin/grok' }
  const text = formatDoctor(machine({ find: (name) => at[name] ?? null }), { home: '/root' })
  assert.match(text, /found at \/srv\/root\/bin\/claude/)
  assert.match(text, /found at ~\/bin\/grok/)
})

test('only git and gh are asked for a version', () => {
  const asked = []
  machine({ tools: ['git', 'gh', 'claude', 'grok', 'codex', 'gemini'], version: (path) => { asked.push(path); return 'v' } })
  assert.deepEqual(asked.sort(), ['/bin/gh', '/bin/git'])
})

test('the real command starts no AI tool, and exits 1 only when it cannot work', { skip: process.platform === 'win32' }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ai = ['claude', 'grok', 'codex', 'gemini']
  for (const name of ai) {
    writeFileSync(join(dir, name), '#!/bin/sh\n: > "$0.started"\n')
    chmodSync(join(dir, name), 0o755)
  }
  const run = (PATH) => spawnSync(process.execPath, [CLI, 'doctor'], { encoding: 'utf8', env: { ...process.env, PATH } })
  const healthy = run(`${dir}${delimiter}${process.env.PATH}`)
  assert.equal(healthy.status, 0, healthy.stdout)
  for (const name of ai) {
    assert.ok(healthy.stdout.includes(`${name}: found at `), name)
    assert.equal(existsSync(join(dir, `${name}.started`)), false, name)
  }
  assert.equal(run('').status, 1)
})

test('the command prints text, or the same facts as JSON, and refuses other arguments', () => {
  const run = (...args) => spawnSync(process.execPath, [CLI, 'doctor', ...args], { encoding: 'utf8' })
  assert.match(run().stdout, /^Core\n[\s\S]*\nNext: /)
  const json = JSON.parse(run('--json').stdout)
  assert.deepEqual(Object.keys(json), ['ok', 'core', 'harnesses', 'accounts', 'events', 'optional', 'next'])
  for (const args of [['--yes'], ['a', 'b']]) assert.match(run(...args).stderr, /^Usage: turnmesh doctor/)
})

test('a folder name never passes for a missing commit', (t) => {
  const dir = join(mkdtempSync(join(tmpdir(), 'tm-')), 'no commit yet')
  t.after(() => rmSync(dirname(dir), { recursive: true, force: true }))
  mkdirSync(dir)
  const out = spawnSync(process.execPath, [CLI, 'doctor', '--json'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) } })
  assert.match(out.stdout + out.stderr, /git init/)
})
