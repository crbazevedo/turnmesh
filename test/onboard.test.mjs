import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findInstalled, onboard, parseAnswer } from '../src/onboard.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))

/** `claude` on the PATH and `grok` in another folder. Each leaves a mark if it is started. */
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-onboard-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const [bin, other, cwd, started] = ['bin', 'other', 'app', 'started'].map((name) => join(dir, name))
  for (const folder of [bin, other, cwd]) mkdirSync(folder)
  for (const file of [join(bin, 'claude'), join(other, 'grok')]) {
    writeFileSync(file, `#!/bin/sh\necho x > "${started}"\n`)
    chmodSync(file, 0o755)
  }
  const run = (...args) => spawnSync(process.execPath, [CLI, 'onboard', ...args], { cwd, encoding: 'utf8', input: '', env: { HOME: dir, PATH: bin, OPENROUTER_API_KEY: 'sk-or-secret-value' } })
  return { other, cwd, started, run }
}

test('an answer is read by number or name, and a bad one is not repeated', () => {
  assert.deepEqual(parseAnswer('1, grok 1'), ['claude', 'grok'])
  assert.deepEqual(parseAnswer('none'), [])
  for (const bad of ['', '0', '99', 'claude sk-or-secret-value', 'none claude']) {
    assert.throws(() => parseAnswer(bad), (err) => /Answer with numbers/.test(err.message) && !err.message.includes('secret'), bad)
  }
})

test('another folder is looked into only when it is named', (t) => {
  const p = setup(t)
  const looked = []
  const find = (bin) => { looked.push(bin); return null }
  findInstalled({ find, env: {} })
  assert.deepEqual(looked, ['claude', 'grok', 'codex', 'gemini'])
  assert.match(p.run('--have', 'grok').stdout, /not found: grok: not on your PATH\n +next: .*--also/)
  const named = p.run('--have', 'grok', '--also', p.other)
  assert.equal(named.status, 0, named.stderr)
  assert.match(named.stdout, /not wired: grok: found at .+other\/grok.+\n +next: .*full path/)
  assert.match(named.stdout, /also found, not in your answer: claude/)
})

test('without a terminal it asks and stops; it starts no tool, shows no key and writes nothing', (t) => {
  const p = setup(t)
  const asked = p.run()
  assert.equal(asked.status, 0, asked.stderr)
  assert.match(asked.stdout, /Which of these do you have\?[\s\S]*--have claude,grok/)
  assert.doesNotMatch(asked.stdout, /What you have/)
  assert.equal(JSON.parse(p.run('--json').stdout).answerWith, '--have')
  const answered = p.run('--have', 'claude,openrouter,antigravity')
  assert.match(answered.stdout, /unchecked: claude: found at .+sign-in not checked/)
  assert.match(answered.stdout, /not wired: openrouter:[\s\S]*not wired: antigravity:/)
  for (const r of [asked, answered, p.run('--have', 'sk-or-secret-value'), p.run('sk-or-secret-value')]) {
    assert.doesNotMatch(r.stdout + r.stderr, /secret-value/)
  }
  assert.equal(existsSync(p.started), false)
  assert.deepEqual(readdirSync(p.cwd), [])
})

test('a loop that never ran is named with a next step', (t) => {
  const now = Date.parse('2026-12-24T12:00:00Z')
  const events = [{ type: 'discovery_run', loop: 'bug_hunt', at: '2026-12-24T11:00:00Z' }]
  const { loops } = onboard({ have: [], tools: [], events, now })
  const state = Object.fromEntries(loops.map((l) => [l.name, l.state]))
  assert.deepEqual(state, { job_shop: 'never ran', proactive_horizon: 'never ran', bug_hunt: 'ran', self_improve: 'never ran' })
  assert.ok(loops.every((l) => l.state === 'ran' || l.next))
  assert.equal(onboard({ have: [], tools: [] }).loops[0].state, 'unchecked')
  const p = setup(t)
  const log = join(p.cwd, 'events.jsonl')
  writeFileSync(log, '')
  assert.match(p.run('--have', 'none', '--log', log).stdout, /never ran: bug_hunt/)
  assert.match(p.run('--have', 'none', '--log', join(p.cwd, 'no')).stderr, /No event log at/)
})

import { readFileSync } from 'node:fs'
import * as first from '../src/onboard.mjs'
const cases = JSON.parse(readFileSync(new URL('../docs/specs/TM-220-cases.json', import.meta.url)))
const scope = { instance: 'local-b', account: 'b', role: 'worker', direction: 'invoke',
  resource: 'sample revision', operation: 'build', epoch: 2 }
const grant = { ...scope, surface: 'cli', worker: 'author-b', cost: 'included', observed: 9, expires: 12, enabled: true }
const build = { ...cases.previews.find(r => r.id === 'build'), enabled: true, ...scope,
  due: 'Friday', destination: 'here', inputs: ['patch'], duration: 'one turn', proof: 'tests' }

test('C1/C3 replay all paths with zero effects and no authority from the fixture', () => {
  for (const { next, id, effects, ...row } of cases.previews) {
    const draft = first.previewAssignment(id === 'build' ? build : row, grant, 10)
    assert.equal(draft.next, next, id)
    assert.deepEqual(draft.effects, effects)
    assert.equal(draft.send, false)
  }
  assert.equal(first.previewAssignment(build, null, 10).next, 'reconnect')
  for (const key of Object.keys(scope)) {
    for (const value of [undefined, 'different']) {
      assert.notEqual(first.previewAssignment(build, { ...grant, [key]: value }, 10).next, 'preview', key)
    }
  }
  for (const change of [{ surface: 'api' }, { worker: 'other' }, { cost: 'unknown' }, { expires: 10 }, { observed: 11 }, { enabled: false }, { expires: '11' }])
    assert.notEqual(first.previewAssignment(build, { ...grant, ...change }, 10).next, 'preview')
  for (const change of [{ enabled: false }, { reviewer: null }, { reviewer: build.worker },
    { cost: 'paid' }, { direction: 'send' }, { due: '' }, { evidence: 'declared' }, { runObserved: false }])
    assert.notEqual(first.previewAssignment({ ...build, ...change }, grant, 10).next, 'preview')
  const personal = { ...build, operation: 'compare', reviewer: null }
  assert.equal(first.previewAssignment(personal, { ...grant, operation: 'compare' }, 10).next, 'preview')
})

test('C1/C3 CLI distinguishes declaration, discovery and a local pause in both journeys', t => {
  const p = setup(t)
  for (const mode of ['personal', 'build']) {
    const run = (...args) => JSON.parse(p.run('--preview', mode, '--json', ...args).stdout).draft
    const draft = run('--have', 'codex,claude,codex', '--disabled', 'codex')
    assert.equal(draft.next, 'keep-disabled')
    assert.equal(draft.worker, 'codex')
    assert.equal(draft.mode, mode)
    for (const key of ['owner', 'resource', 'inputs', 'destination', 'duration', 'result', 'proof', 'due', 'check', 'cost'])
      assert.ok(draft[key], key)
    assert.equal(run('--have', 'claude').next, 'check-sign-in')
    assert.equal(run('--have', 'none').next, 'local-example')
    assert.equal(run('--have', 'codex').next, 'reconnect')
  }
  assert.equal(existsSync(p.started), false)
  assert.deepEqual(readdirSync(p.cwd), [])
})

test('C4 exact tip window, dismissal, opt-out and sticky local choice on return', t => {
  for (const r of cases.tips) {
    const tips = first.guidance({ start: 0, optOut: r.optOut }, r.minutes * 60000)
    assert.equal(tips.visible, r.visible)
    assert.equal(tips.safetyVisible, true)
  }
  const p = setup(t)
  const visit = (...args) => JSON.parse(p.run('--have', 'none', '--preview', 'personal', '--json', ...args).stdout)
  assert.equal(visit().tips.visible, false)
  assert.equal(visit('--tips', 'start').tips.visible, true)
  assert.equal(visit().tips.visible, true)
  assert.equal(visit('--tips', 'dismiss').tips.visible, false)
  assert.equal(visit('--tips', 'off').tips.visible, false)
  const again = visit('--tips', 'start')
  assert.equal(again.tips.visible, false)
  assert.equal(again.draft.send, false)
  assert.equal(again.tips.safetyVisible, true)
})

test('C4 never drops a tip choice when the tool question is unanswered or HOME is unsafe', t => {
  const p = setup(t)
  const preview = ['--preview', 'build', '--json']
  const visit = (...args) => JSON.parse(p.run(...preview, ...args).stdout)
  assert.equal(visit('--have', 'none', '--tips', 'start').tips.visible, true)
  assert.equal(visit('--tips', 'off').tips.visible, false)
  assert.equal(visit('--have', 'none').tips.visible, false)
  for (const HOME of ['', 'relative']) {
    const r = spawnSync(process.execPath, [CLI, 'onboard', ...preview, '--have', 'none', '--tips', 'start'],
      { cwd: p.cwd, env: { HOME, PATH: '' } })
    assert.equal(r.status, 1)
    assert.deepEqual(readdirSync(p.cwd), [])
  }
})

test('C4 rechecks the preference after waiting for a terminal answer', async t => {
  const { spawn } = await import('node:child_process')
  const p = setup(t)
  const args = ['--preview', 'personal']
  assert.equal(p.run(...args, '--have', 'none', '--tips', 'start').status, 0)
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,process.stdin.isTTY=true', CLI, 'onboard', ...args],
    { env: { HOME: join(p.cwd, '..'), PATH: '' }, cwd: p.cwd, timeout: 8000 })
  let out = ''
  child.stdout.on('data', s => { out += s })
  let optOut
  child.stderr.once('data', () => {
    optOut = p.run(...args, '--tips', 'off', '--json')
    child.stdin.end('none\n')
  })
  assert.equal(await new Promise(done => child.on('close', done)), 0)
  assert.equal(optOut.status, 0)
  assert.match(out, /Sample draft/)
  assert.doesNotMatch(out, /Who will check the result/)
})
