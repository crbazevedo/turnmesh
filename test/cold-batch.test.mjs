import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync, readFileSync, appendFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import * as core from '../src/coordinator.mjs'
import { writeJsonAtomic } from '../src/atomic.mjs'

const json = file => JSON.parse(readFileSync(file))
const ids = ['A', 'B']
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cold-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = core.claimCoordinator(dir, 'old')
  const p = core.statePaths(dir)
  const files = () => [p.log, p.pointers, p.snapshot, p.availability].map(f => readFileSync(f, 'utf8'))
  const request = (id, action, epoch = 1) => ({ verified: true, action, commit: 'b'.repeat(40), evidence: 'test',
    disposition: 'stopped', proof: 'exit-' + id, binding: { taskId: id, operationId: id, epoch,
      base: 'a'.repeat(40), digest: 'c'.repeat(64), harness: 'fixture', target: 'refs/heads/' + id,
      artifact: id + epoch, slot: id + epoch } })
  const run = (id, action, epoch) => core.manageAttempt(dir, { token, compareAndSwap: () => true,
    resolve: () => request(id, action, epoch) })
  for (const id of ids) {
    core.changeTasks(dir, { action: 'add', item: { id } }, { token })
    run(id, 'dispatch')
  }
  const locked = fn => core.withStateLock(dir, fn)
  const cut = (order = ids) => locked(() => core.acceptedBatchCut(dir, order))
  const start = (order = ids) => locked(() => core.beginPublisherBatch(dir, order).checkpoint)
  const read = (pin, order = ids) => locked(() => core.publisherProgress(dir, order, pin))
  return { dir, token, p, files, request, run, cut, start, read, locked }
}

function ready(t) {
  const w = fixture(t)
  for (const id of ids) w.run(id, 'accept')
  const checkpoint = w.start()
  const { binding, commit } = w.request('A')
  const right = { binding, commit, head: commit, marker: commit, final: 'APPLIED_FINAL', inTransit: false, refused: false }
  const call = { token: w.token, ids, checkpoint, resolve: () => w.request('A', 'confirmPublication'), readReceipt: () => right }
  const confirm = opts => core.confirmPublication(w.dir, { ...call, ...opts })
  return { ...w, checkpoint, call, right, confirm }
}

test('C1 exact membership, lock and ordered prefix', t => {
  const w = fixture(t)
  w.run('A', 'accept')
  assert.throws(() => w.start(), /batch/)
  w.run('B', 'accept')
  const pin = w.start(), reversed = ['B', 'A']
  assert.equal(pin.lastSeq, 6)
  assert.notDeepEqual(pin, w.start(reversed))
  assert.throws(() => w.read(pin, reversed), /checkpoint/)
  for (const order of [[], ['A'], ['A', 'A'], ['A', 'X']]) assert.throws(() => w.cut(order), /batch/)
  for (const bad of [null, undefined, { ...pin, digest: 'changed' }, { ...pin, lastSeq: 5 }])
    assert.throws(() => w.read(bad), /checkpoint/)
  assert.throws(() => core.beginPublisherBatch(w.dir, ids), /lock/)
  assert.throws(() => core.publisherProgress(w.dir, ids, pin), /lock/)
  assert.throws(() => core.acceptedBatchCut(w.dir, ids), /lock/)
})

test('C1 reject a foreign epoch and interleaved publication before the last acceptance', t => {
  const w = fixture(t)
  w.run('A', 'dispatch', 2)
  w.run('A', 'accept', 2)
  w.run('B', 'accept')
  assert.throws(() => w.cut(), /batch/)
  const x = fixture(t)
  x.run('A', 'accept')
  x.run('A', 'publish')
  x.run('B', 'accept')
  assert.throws(() => x.start(), /checkpoint|receipt/)
})

for (const fault of ['start seal', 'commit', 'torn', 'observation', 'foreign', 'duplicate']) {
  test('C1 reject ' + fault + ' without confirming', t => {
    const w = ready(t), p = w.p
    if (fault === 'start seal') writeJsonAtomic(p.pointers, { ...json(p.pointers), startDigestV1: 'drift' })
    if (fault === 'commit') {
      const doc = json(p.pointers)
      doc.items[0].commit = 'f'.repeat(40)
      writeJsonAtomic(p.pointers, doc)
    }
    if (fault === 'torn') appendFileSync(p.log, '{"seq":7')
    if (fault === 'observation') appendFileSync(p.log, '{"seq":7,"type":"note"}\n')
    if (fault === 'foreign') appendFileSync(p.log, '{"seq":7,"taskId":"X","type":"attempt_published"}\n')
    if (fault === 'duplicate') w.run('B', 'accept')
    const before = w.files()
    assert.throws(() => w.read(w.checkpoint))
    assert.throws(() => w.confirm())
    assert.deepEqual(w.files(), before)
  })
}

test('C2 a generic early release is visible but invalid for a strict publisher', t => {
  const w = ready(t)
  w.run('A', 'publish')
  w.run('B', 'release')
  assert.deepEqual(w.cut().attempts.map(x => [x.published, x.released]), [[true, false], [false, true]])
  assert.throws(() => w.read(w.checkpoint), /receipt/)
  w.run('B', 'publish')
  w.run('A', 'release')
  assert.deepEqual(w.cut().openTasks, [])
  assert.throws(() => w.read(w.checkpoint), /receipt/)
})

test('C2 only explicit receipts reduce their respective debts', t => {
  const { run, start, read, checkpoint, p } = ready(t)
  appendFileSync(p.log, ' \t\n')
  run('A', 'publish')
  const x = read(checkpoint)
  assert.deepEqual(x.unpublished, ['B'])
  assert.deepEqual(x.held, ids)
  assert.deepEqual(x.openTasks, ids)
  assert.deepEqual(x.checkpoint, checkpoint)
  assert.throws(() => start(), /checkpoint/)
  run('A', 'release')
  run('B', 'publish')
  const y = read(checkpoint)
  assert.deepEqual(y.unpublished, [])
  assert.deepEqual(y.held, ['B'])
  assert.deepEqual(y.receiptProofs, { A: 'exit-A' })
  run('B', 'release')
  assert.deepEqual(read(checkpoint).openTasks, [])
})

test('C3 reject unauthorized actions, stale manifests and ambiguous destination evidence', t => {
  const w = ready(t), request = w.call.resolve(), right = w.right, before = w.files()
  let reads = 0, writes = 0
  w.call.readReceipt = () => { reads++; return right }
  w.call.compareAndSwap = () => { writes++; return true }
  assert.throws(() => core.manageAttempt(w.dir, w.call))
  for (const action of ['publish', 'release', 'dispatch', 'cancel'])
    assert.throws(() => w.confirm({ resolve: () => ({ ...request, action }) }))
  for (const change of [{ verified: false }, { evidence: 'other' }, { commit: 'e'.repeat(40) },
    { binding: { ...request.binding, operationId: 'other' } }])
    assert.throws(() => w.confirm({ resolve: () => ({ ...request, ...change }) }))
  assert.throws(() => w.confirm({ token: 'retired' }), core.LeaseError)
  assert.throws(() => w.confirm({ checkpoint: undefined }))
  assert.throws(() => w.confirm({ ids: ['B', 'A'] }))
  assert.equal(reads, 0)
  for (const receipt of [true, null, Promise.resolve(right),
    Object.defineProperty({ ...right }, 'then', { value() {} }),
    { ...right, get refused() { return false } }, ...[
    { binding: { ...right.binding, target: 'other' } }, { binding: { ...right.binding, epoch: 2 } },
    { final: 'IN_TRANSIT' }, { marker: null }, { head: right.binding.base }, { refused: true },
    { commit: 'e'.repeat(40) }, { inTransit: true }, { inTransit: undefined }, { extra: true }
  ].map(diff => ({ ...right, ...diff }))]) {
    assert.throws(() => w.confirm({ readReceipt: () => receipt }), /unconfirmed/)
  }
  assert.equal(writes, 0)
  assert.deepEqual(w.files(), before)
})

test('C3 recheck authority after the receipt and before appending', t => {
  const w = ready(t), before = w.files().slice(0, 3)
  assert.throws(() => w.confirm({ readReceipt() {
    writeJsonAtomic(w.p.availability, { coordinator: { current: 'other', token: 'changed' } })
    return w.right
  } }), core.LeaseError)
  assert.deepEqual(w.files().slice(0, 3), before)
})

test('C3 cold confirmation reads two external records after a lost response, no repeat or release', t => {
  const w = ready(t), head = join(w.dir, 'head'), marker = join(w.dir, 'marker')
  let effects = 0
  assert.throws(() => core.manageAttempt(w.dir, { token: w.token, resolve: () => w.request('A', 'publish'),
    compareAndSwap(binding, commit) {
      effects++
      writeJsonAtomic(head, commit)
      writeJsonAtomic(marker, { binding, commit })
      throw Error('lost response')
    } }), /lost response/)
  const external = () => [head, marker].map(f => readFileSync(f, 'utf8'))
  const before = external()
  appendFileSync(w.p.log, '\r\n')
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { confirmPublication, currentLease } from '${new URL('../src/coordinator.mjs', import.meta.url)}'
    import { readFileSync } from 'node:fs'
    const read = f => JSON.parse(readFileSync(f))
    const dir = process.cwd()
    confirmPublication(dir, { token: currentLease(dir).token, ids: ['A','B'],
      checkpoint: ${JSON.stringify(w.checkpoint)}, resolve: () => (${JSON.stringify(w.call.resolve())}),
      readReceipt() {
        const m = read('marker')
        return { ...m, head: read('head'), marker: m.commit, final: 'APPLIED_FINAL', inTransit: false, refused: false }
      } })
  `], { cwd: w.dir, encoding: 'utf8', timeout: 10000 })
  assert.equal(child.status, 0, child.stderr)
  const after = w.files()
  assert.throws(() => w.confirm())
  assert.deepEqual(w.files(), after)
  const x = w.read(w.checkpoint)
  assert.equal(x.lastSeq, 7)
  assert.deepEqual(x.unpublished, ['B'])
  assert.deepEqual(x.held, ids)
  assert.deepEqual(external(), before)
  assert.equal(effects, 1)
})

test('C3 a session grant must prove completed delivery', t => {
  const w = ready(t)
  const grant = { ...core.currentLease(w.dir), grantVersion: 2, grantId: crypto.randomUUID(), sessionId: 's' }
  for (const deliveryPending of [true, null, undefined]) {
    writeJsonAtomic(w.p.availability, { coordinator: { ...grant, deliveryPending } })
    assert.throws(() => w.confirm(), core.LeaseError)
  }
  writeJsonAtomic(w.p.availability, { coordinator: { ...grant, deliveryPending: false } })
  assert.equal(w.confirm().status, 'published')
})
