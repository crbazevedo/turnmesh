import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { createReader, createPanel } from '../src/panel.mjs'
import { localAuthority, resumeDelivery } from '../src/local-authority.mjs'
import { changeTasks, claimCoordinator, beginPublisherBatch, publisherProgress,
  currentLease, manageAttempt, withStateLock } from '../src/coordinator.mjs'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'panel-d3-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'publisher'), source = join(root, 'observer')
  mkdirSync(dir)
  mkdirSync(source)
  let clock = Date.now()
  const observer = { dir: source, project: 'product', run: 'trial1', from: 'codex', to: 'claude' }
  const options = { dir, observer, now: () => clock }
  const file = join(source, 'observation.json')
  const snapshot = () => ({ publisher: dir, source, project: 'product', run: 'trial1',
    from: 'codex', to: 'claude', at: clock, watcher: 'watching',
    handoff: { status: 'running', phase: 'verify', rehearsal: true } })
  const send = patch => writeJsonAtomic(file, { ...snapshot(), ...patch })
  const { token } = claimCoordinator(dir, 'codex', { sessionId: 'first' })
  writeJsonAtomic(join(dir, 'last-handoff.json'), { status: 'waiting', resume: 'legacy-only' })
  const read = () => createReader(options)
  const bytes = path => readdirSync(path).sort().map(f => [f, readFileSync(join(path, f))])
  return { dir, source, file, read, options, token, snapshot, send, bytes, tick: (ms = 1) => { clock += ms } }
}

test('C1 fresh, foreign, missing, stale and restored history never change authority', t => {
  const f = fixture(t), r = f.read()
  assert.equal(createReader({ dir: f.dir }).state().handoff.resume, 'legacy-only')
  const check = status => {
    const s = r.state()
    assert.equal(s.observer.status, status)
    assert.deepEqual(r.stats().observer, s.observer)
    assert.equal(s.availability.coordinator.state, 'active')
    assert.equal(s.handoff?.status ?? null, status === 'fresh' ? 'running' : null)
  }
  check('missing')
  f.send()
  check('fresh')
  const first = f.snapshot()
  f.tick()
  f.send()
  check('fresh')
  f.send(first)
  check('stale')
  f.tick()
  f.send()
  check('fresh')
  f.send({ watcher: 'silent' })
  check('invalid')
  f.tick(10001)
  check('stale')
  for (const key of ['project', 'run', 'publisher', 'source', 'from', 'to']) {
    f.send({ [key]: 'elsewhere' })
    check('mismatch')
  }
  f.send({ at: f.snapshot().at + 1000 })
  check('stale')
  f.send()
  check('fresh')
  rmSync(f.file)
  check('missing')
})

test('C1 C2 reject malformed snapshots, directory overlap, links and replacement', t => {
  const f = fixture(t), { dir, source, file, options } = f
  const alias = join(source, '..', 'alias'), child = join(dir, 'child')
  symlinkSync(dir, alias)
  mkdirSync(child)
  for (const patch of [{ dir }, { dir: alias }, { dir: child }, { dir: join(dir, '..') },
    { project: '' }, { run: ' ' }, { to: 'codex' }, { extra: true }])
    assert.throws(() => createReader({ ...options, observer: { ...options.observer, ...patch } }), /observer/i)
  const r = f.read()
  const reject = () => {
    const s = r.state()
    assert.equal(s.handoff, null)
    assert.notEqual(s.observer.status, 'fresh')
    assert.doesNotMatch(JSON.stringify([s, r.stats()]), /private-note|legacy-only|trial1/)
  }
  for (const patch of [{ at: null }, { watcher: 'private-note' }, { token: 'private-note' },
    { handoff: { ...f.snapshot().handoff, resume: 'private-note' } },
    { handoff: { status: 'concluded', phase: 'start', rehearsal: false } }]) {
    f.send(patch)
    reject()
  }
  for (const v of ['{', Buffer.from([255]), ' '.repeat(17000),
    JSON.stringify(f.snapshot()).replace('{', '{"run":"wrong",')]) {
    writeFileSync(file, v)
    reject()
  }
  f.send()
  renameSync(file, file + '.saved')
  for (const link of [linkSync, symlinkSync]) {
    link(file + '.saved', file)
    reject()
    rmSync(file)
  }
  renameSync(source, source + '.old')
  mkdirSync(source)
  f.send()
  reject()
})

test('C2 observer HTTP is read-only, retains no diagnostics and withdraws stale SSE', async t => {
  const f = fixture(t)
  f.send()
  const before = [f.bytes(f.dir), f.bytes(f.source)]
  const server = createPanel(f.options)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const get = (path, init) => fetch('http://127.0.0.1:' + server.address().port + path,
    { signal: AbortSignal.timeout(12000), ...init })
  const post = await get('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ usageMode: 'balanced' }) })
  assert.equal(post.status, 405)
  assert.throws(() => f.read().setMode('balanced'), /read.only/i)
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
      const end = buffer.indexOf('\n\n'), line = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      if (line.startsWith('data: ')) return JSON.parse(line.slice(6))
    }
  }
  const s = await frame()
  assert.equal(s.handoff.from, 'codex')
  assert.equal(s.handoff.to, 'claude')
  assert.equal(s.handoff.steps[2].status, 'running')
  assert.equal(s.observer.watcher, 'watching')
  for (const v of [s, await (await get('/api/stats')).json(), await (await get('/api/state')).json()]) {
    assert.equal(v.observer.status, 'fresh')
    for (const secret of [f.token, f.dir, f.source, 'trial1', 'legacy-only']) assert.ok(!JSON.stringify(v).includes(secret))
  }
  f.tick(10001)
  assert.equal((await frame()).handoff, null)
  assert.deepEqual([f.bytes(f.dir), f.bytes(f.source)], before)
})

test('C2 CLI accepts one explicit binding, rejects partial or ambiguous flags', async t => {
  const f = fixture(t)
  changeTasks(f.dir, { action: 'add', item: { id: 'T' } }, { token: f.token })
  const args = ['--observer', f.source, '--project', 'product', '--run', 'trial1', '--from', 'codex', '--to', 'claude']
  async function launch(extra, valid) {
    const p = spawn(process.execPath, ['src/cli.mjs', 'panel', f.dir, '--port', '0', ...extra], { timeout: 8000 })
    try {
      const [line] = await Promise.race([once(p.stdout, 'data'), once(p, 'exit')])
      if (!valid) return assert.equal(line, 1)
      const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0]
      f.send({ at: Date.now() })
      assert.equal((await (await fetch(url + '/api/state')).json()).observer.status, 'fresh')
    } finally { p.kill() }
  }
  for (const extra of [args.slice(0, 2), [...args, '--run', 'other'], [...args, '--sample'], ['--observer=x']])
    await launch(extra, false)
  await launch(args, true)
})

test('C3 observation refresh preserves the prepared offer, pinned batch and restart', async t => {
  const f = fixture(t), { dir, token } = f, ids = ['T']
  changeTasks(dir, { action: 'add', item: { id: 'T' } }, { token })
  const binding = { taskId: 'T', epoch: 1, operationId: 'emit', harness: 'worker', slot: 'only',
    artifact: 'a', base: 'a'.repeat(40), target: 'ref', digest: 'c'.repeat(64) }
  for (const action of ['dispatch', 'accept']) manageAttempt(dir, { token, resolve: () =>
    ({ action, binding, evidence: 'ok', verified: true, commit: 'b'.repeat(40) }) })
  const { checkpoint } = withStateLock(dir, () => beginPublisherBatch(dir, ids))
  const progress = () => withStateLock(dir, () => publisherProgress(dir, ids, checkpoint))
  const original = progress()
  const transfer = localAuthority(dir, { token, sessionId: 'first', deliver: () => false })
    .prepare({ id: 'trial1', from: 'codex', to: 'claude' })
  const r = f.read()
  function check(phase, expected) {
    const before = f.bytes(dir)
    f.tick()
    f.send({ handoff: { status: 'running', phase, rehearsal: false } })
    for (const reader of [r, f.read()]) {
      const s = reader.state()
      assert.equal(s.handoff.steps.find(x => x.status === 'running').phase, phase)
      assert.equal(s.availability.coordinator.state, expected)
      assert.equal(s.obligations.unpublished, 1)
      assert.equal(s.obligations.held, 1)
      assert.deepEqual(s.obligations, reader.stats().alwaysOn.obligations)
    }
    assert.deepEqual(f.bytes(dir), before)
    assert.deepEqual(progress(), original)
  }
  check('verify', 'active')
  assert.equal(transfer.moveLease(transfer.offer, 'next'), 'committed')
  assert.equal(await transfer.deliver(), 'delivery_pending')
  check('switch', 'delivery_pending')
  assert.equal(await resumeDelivery(dir, () => true, currentLease(dir).grantId), 'delivered')
  check('drain', 'active')
})

test('C2 observation data cannot also be a roadmap or rituals source', t => {
  const f = fixture(t), { options, source, file } = f
  f.send()
  const alias = join(f.dir, 'plan.json')
  for (const patch of [{ roadmapFile: file }, { ritualsDir: source }])
    assert.throws(() => createReader({ ...options, ...patch }).state(), /observer/i)
  const r = createReader({ ...options, roadmapFile: alias })
  assert.equal(r.state().observer.status, 'fresh')
  for (const link of [symlinkSync, linkSync]) {
    link(file, alias)
    assert.throws(() => r.state(), /observer/i)
    assert.throws(() => r.stats(), /observer/i)
    rmSync(alias)
  }
  const ritualsDir = join(f.dir, 'rituals')
  mkdirSync(ritualsDir)
  const other = createReader({ ...options, ritualsDir })
  symlinkSync(file, join(ritualsDir, 'one.json'))
  assert.throws(() => other.rituals(), /observer/i)
  writeJsonAtomic(alias, { projects: [{ id: 'product' }], stories: [] })
  assert.equal(r.state().observer.status, 'fresh')
})
