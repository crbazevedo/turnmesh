import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeStarter } from '../src/init.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))

/** An empty folder, and a PATH where only these tools are installed. Each leaves a mark if it is started. */
function setup(t, ...tools) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-init-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const [bin, cwd, started] = ['bin', 'app', 'started'].map((name) => join(dir, name))
  mkdirSync(bin)
  mkdirSync(cwd)
  symlinkSync(process.execPath, join(bin, 'node'))
  for (const tool of tools) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho x > "${started}"\n`)
    chmodSync(join(bin, tool), 0o755)
  }
  const sh = (command) => spawnSync('/bin/sh', ['-c', command], { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } })
  const init = (...args) => spawnSync(process.execPath, [CLI, 'init', ...args], { cwd, encoding: 'utf8', env: { ...process.env, PATH: bin } })
  return { cwd, started, sh, init }
}

test('it reports the tools, starts none, and the command it prints works', (t) => {
  const p = setup(t, 'claude', 'grok')
  p.sh('git init -q && git -c user.name=TurnMesh -c user.email=turnmesh@local commit -q --allow-empty -m base')
  const r = p.init("my task's.json")
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /claude: \/.+\ngrok: \/.+\ncodex: not found\ngemini: not found\n/)
  assert.match(r.stdout, /grok is left out: its command line is not known/)
  assert.doesNotMatch(r.stdout, /(claude|codex|gemini) is left out/)
  assert.deepEqual(JSON.parse(readFileSync(join(p.cwd, "my task's.json"), 'utf8')).tools, { claude: {} })
  const next = p.sh(r.stdout.match(/^Next, .+?: (.+)$/m)[1])
  assert.equal(next.status, 0, next.stderr)
  assert.match(next.stdout, /Tool: claude,[\s\S]*Nothing was started/)
  assert.equal(existsSync(p.started), false)
})

test('without a tool whose command is known it writes nothing and says what to do', (t) => {
  for (const tools of [[], ['codex']]) {
    const p = setup(t, ...tools)
    const r = p.init()
    assert.equal(r.status, 1)
    assert.match(r.stderr, /Nothing was written\. Install claude/)
    assert.equal(/codex is left out/.test(r.stdout), tools.length === 1)
    assert.deepEqual(readdirSync(p.cwd), [])
  }
})

test('whatever is already there stays as it was', (t) => {
  const p = setup(t, 'claude')
  const file = join(p.cwd, 'tasks.json')
  writeFileSync(file, 'mine')
  const r = p.init()
  assert.equal(r.status, 1)
  assert.match(r.stderr, /tasks\.json already exists/)
  assert.equal(writeStarter(file, ['claude']), false)
  assert.equal(readFileSync(file, 'utf8'), 'mine')
  symlinkSync('nowhere', join(p.cwd, 'link.json'))
  assert.equal(p.init('link.json').status, 1)
  assert.ok(lstatSync(join(p.cwd, 'link.json')).isSymbolicLink())
  assert.deepEqual(readdirSync(p.cwd).sort(), ['link.json', 'tasks.json'])
})

test('bad arguments and a place it cannot write to get one clear line', (t) => {
  const p = setup(t, 'claude')
  for (const args of [['--yes'], ['a.json', 'b.json'], ['']]) assert.match(p.init(...args).stderr, /^Usage: turnmesh init \[tasks\.json\]\n$/)
  writeFileSync(join(p.cwd, 'file'), '')
  assert.match(p.init('file/tasks.json').stderr, /^Could not write file\/tasks\.json: [^\n]+\n$/)
})
