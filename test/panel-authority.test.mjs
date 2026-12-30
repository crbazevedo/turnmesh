import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { changeTasks, claimCoordinator, currentLease, statePaths } from '../src/coordinator.mjs'
import { projectHandoff } from '../src/handoff.mjs'
import { localAuthority, resumeDelivery } from '../src/local-authority.mjs'
import { activateCustody, stageCustody } from '../src/recovery-custody.mjs'
import { createPanel, createReader, writeSample } from '../src/panel.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'panel-authority-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = statePaths(dir).availability, options = { dir, roadmapFile: join(dir, 'roadmap.json') }
  const { state } = createReader(options)
  const put = (coordinator, harnesses = {}) => writeJsonAtomic(file, { coordinator, harnesses })
  const read = () => state().availability.coordinator
  async function serve() {
    const s = createPanel(options)
    await new Promise(resolve => s.listen(0, '127.0.0.1', resolve))
    t.after(() => { s.closeAllConnections(); s.close() })
    return path => fetch('http://127.0.0.1:' + s.address().port + path, { signal: AbortSignal.timeout(12000) })
  }
  return { dir, file, state, put, read, serve }
}

test('C1 vacancy HTTP and C3 SSE refresh after a new grant', async t => {
  const f = fixture(t)
  f.put(null)
  const get = await f.serve()
  for (const route of ['/api/stats', '/api/state']) assert.equal((await get(route)).status, 200)
  const stream = (await get('/events')).body.pipeThrough(new TextDecoderStream()).getReader()
  t.after(() => stream.cancel().catch(() => {}))
  let buffer = ''
  async function frame() {
    for (;;) {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await stream.read()
        assert.equal(done, false)
        buffer += value
      }
      const pos = buffer.indexOf('\n\n'), data = buffer.slice(0, pos)
      buffer = buffer.slice(pos + 2)
      if (data.startsWith('data: ')) return JSON.parse(data.slice(6))
    }
  }
  assert.equal((await frame()).availability.coordinator.state, 'vacant')
  const { token } = claimCoordinator(f.dir, 'claude', { sessionId: 'b' })
  const next = await frame()
  assert.equal(next.availability.coordinator.state, 'active')
  assert.ok(!JSON.stringify(next).includes(token))
})

test('C1 invalid records, ineligible sessions, sample and legacy', t => {
  const f = fixture(t)
  assert.equal(f.read().state, 'unknown')
  claimCoordinator(f.dir, 'codex', { sessionId: 'a' })
  const g = currentLease(f.dir)
  for (const broken of [{}, [], false, { ...g, deliveryPending: null }, { ...g, grantId: g.token },
    { ...g, grantVersion: undefined }, { ...g, sessionId: '' }]) {
    f.put(broken)
    assert.equal(f.read().state, 'unknown')
  }
  for (const entry of [{ enabled: false }, { sessionId: 'retired' }, { available: false }]) {
    f.put(g, { codex: entry })
    assert.equal(f.read().state, 'unknown')
  }
  for (const bytes of ['{', 'null', '{"coordinator":null,"harnesses":[]}']) {
    writeFileSync(f.file, bytes)
    assert.equal(f.read().state, 'unknown')
  }
  writeSample(f.dir)
  assert.equal(f.read().state, 'legacy')
  f.put({ current: 'codex', token: g.token })
  assert.equal(f.read().state, 'legacy')
})

test('C1 pending custody and redaction', t => {
  const f = fixture(t)
  const { token } = claimCoordinator(f.dir, 'codex')
  changeTasks(f.dir, { action: 'add', item: { id: 'T' } }, { token })
  const handle = stageCustody(f.dir, { expected: currentLease(f.dir), to: 'claude', owner: { pid: process.pid, instance: 'one' },
    manifest: 'a'.repeat(64), authorize: () => true })
  const before = readFileSync(f.file)
  assert.equal(f.read().state, 'recovery_pending')
  assert.doesNotMatch(JSON.stringify(f.state()), /pendingRecovery|custodySeal|tm-custody-v1/)
  assert.deepEqual(readFileSync(f.file), before)
  activateCustody(f.dir, { handle, ack: handle.offer, validate: () => true })
  assert.deepEqual(f.read(), { state: 'recovered', current: 'claude' })
})

const failure = outcome => projectHandoff([{ type: 'handoff_started', id: 'h', from: 'codex', to: 'claude' },
  { type: 'handoff_failed', id: 'h', outcome, error: 'failure' }])

test('C2 preserve typed failures without changing legacy status', () => {
  for (const outcome of ['refused', 'returned', 'delivery_pending', 'uncertain', 'superseded', 'return_pending']) {
    assert.equal(failure(outcome).status, 'failed')
    assert.equal(failure(outcome).outcome, outcome)
  }
  assert.ok(!failure(undefined).outcome)
})

test('C3 transfer, activation and revocation agree with real CLI writes', async t => {
  const f = fixture(t)
  const { token } = claimCoordinator(f.dir, 'codex', { sessionId: 'a' })
  changeTasks(f.dir, { action: 'add', item: { id: 'T' } }, { token })
  const tx = localAuthority(f.dir, { token, sessionId: 'a', deliver: () => false })
    .prepare({ id: 'switch', from: 'codex', to: 'claude' })
  assert.equal(tx.moveLease(tx.offer, 'b'), 'committed')
  const g = currentLease(f.dir)
  const beat = key => spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.mjs', import.meta.url)),
    'heartbeat', f.dir], { env: { TM_LEASE: key } }).status
  assert.deepEqual([beat(token), beat(g.token)], [3, 3])
  assert.equal(f.read().state, 'delivery_pending')
  assert.equal(f.read().current, 'claude')
  assert.equal(await resumeDelivery(f.dir, () => true, g.grantId), 'delivered')
  assert.deepEqual([beat(token), beat(g.token)], [3, 0])
  assert.equal(f.read().state, 'active')
})

// Execute the page and its stream listeners. Layout, canvas and navigation are outside this fixture.
function page() {
  const elements = new Map(), noop = () => {}, timers = []
  const element = () => {
    const classes = new Set()
    return { style: {}, dataset: {}, children: [], classList: { add: k => classes.add(k), remove: k => classes.delete(k),
      contains: k => classes.has(k), toggle: noop }, addEventListener(k, fn) { this[k] = fn }, getContext: () => ({ setTransform: noop }),
      querySelectorAll: () => [], querySelector: element, appendChild: noop, insertBefore: noop }
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element())
    return elements.get(id)
  }
  const document = { getElementById: get, createElement: element, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop }
  let es
  class EventSource {
    constructor() { es = this }
    addEventListener(name, fn) { this[name] = fn }
    close() {}
  }
  const ctx = vm.createContext({ document, EventSource, performance, addEventListener: noop, requestAnimationFrame: noop,
    innerWidth: 1400, innerHeight: 900, setInterval: noop, setTimeout: (fn, ms) => timers.push({ fn, ms }),
    clearTimeout: noop, fetch: () => new Promise(noop) })
  ctx.window = ctx
  const run = code => vm.runInContext(code, ctx, { timeout: 2000 })
  run(readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8').split('<script>')[1].split('</script>')[0])
  return { get, run, send: s => es.onmessage({ data: JSON.stringify(s) }), fail: () => es.onerror(), timers }
}

test('C2 view transitions and C3 stream failure and recovery', t => {
  const f = fixture(t), ui = page()
  const show = handoff => ui.send({ ...f.state(), handoff })
  const label = () => ui.get('cmdCoordLabel').textContent
  const marker = () => ui.run('COORDINATOR_ID')
  const toast = ui.get('hoToast')
  claimCoordinator(f.dir, 'claude', { sessionId: 'b' })
  const g = currentLease(f.dir)
  show(null)
  assert.equal(marker(), 'claude')
  f.put({ ...g, deliveryPending: true })
  show(failure('delivery_pending'))
  assert.equal(marker(), null)
  assert.match(label(), /Claude.*pending/i)
  assert.match(toast.innerHTML, /pending/i)
  assert.doesNotMatch(toast.innerHTML, /still the coordinator/)
  ui.run('openHandoffDrawer()')
  assert.match(ui.get('drawer').innerHTML, /pending/i)
  f.put(g)
  show(failure('uncertain'))
  assert.match(label(), /Claude.*active/i)
  assert.equal(ui.get('grantLabel').textContent, label())
  assert.match(ui.get('drawer').innerHTML, /uncertain/i)
  assert.match(toast.innerHTML, /uncertain/i)
  ui.fail()
  assert.equal(marker(), null)
  assert.match(label(), /stale/i)
  ui.run("setFilter('all')")
  assert.equal(marker(), null)
  show(null)
  assert.equal(marker(), 'claude')
  assert.ok(!toast.classList.contains('on'))
  f.put(null)
  show({ ...failure(undefined), status: 'concluded', rehearsal: true })
  assert.equal(marker(), null)
  assert.match(label(), /vacant/i)
  assert.doesNotMatch(toast.innerHTML, /still the coordinator|Continue the conversation/)
  f.put(g)
  show(null)
  const watchdog = ui.timers.findLast(t => t.ms >= 4000 && t.ms <= 10000)
  assert.ok(watchdog)
  watchdog.fn()
  assert.equal(marker(), null)
  assert.match(label(), /stale/i)
})

test('C1 damaged UTF-8 still masks the grant without trusting the decoded record', t => {
  const f = fixture(t)
  const { token } = claimCoordinator(f.dir, 'codex', { sessionId: 'bad-session' })
  writeJsonAtomic(join(f.dir, 'last-handoff.json'), { resume: 'use ' + token })
  const bytes = readFileSync(f.file)
  bytes[bytes.indexOf('bad-session')] = 255
  writeFileSync(f.file, bytes)
  const state = f.state()
  assert.equal(state.availability.coordinator.state, 'unknown')
  assert.ok(!JSON.stringify(state).includes(token))
})

test('C2 stale handoff hover cannot retain instructions or hit a retired route', t => {
  const ui = page(), f = fixture(t)
  ui.send({ ...f.state(), handoff: { ...failure(undefined), status: 'waiting', resume: 'example' } })
  ui.run('HO_DOT = { x: 50, y: 60 }')
  const hover = () => ui.get('meshCanvas').mousemove({ clientX: 50, clientY: 60 })
  hover()
  ui.run("openHandoffDrawer(); globalThis.copied = false; globalThis.navigator = { clipboard: { writeText() { copied = true } } }")
  assert.equal(ui.get('tip').style.opacity, '1')
  ui.fail()
  ui.run('copyHandoff({})')
  assert.equal(ui.run('copied'), false)
  assert.equal(ui.get('tip').style.opacity, '0')
  assert.equal(ui.run('hitHandoff(50, 60)'), false)
})
