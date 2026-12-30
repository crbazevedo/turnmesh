import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { changeTasks, claimCoordinator, currentLease, manageAttempt, beginPublisherBatch,
  publisherProgress, statePaths, withStateLock } from '../src/coordinator.mjs'
import { createHash } from 'node:crypto'

test('C2 two publisher losses after effect and ACK, then cold receipt-only recovery',
  { skip: process.platform === 'win32' }, t => {
    const root = mkdtempSync(join(tmpdir(), 'tm-restart-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const dir = join(root, 'state')
    const first = claimCoordinator(dir, 'first')
    const ids = ['A']
    const intent = { commit: 'b'.repeat(40), evidence: 'tested', binding: { taskId: 'A',
      operationId: 'emit-A', epoch: 1, harness: 'fixture', slot: 'one', artifact: 'result',
      digest: 'd'.repeat(64), base: 'a'.repeat(40), target: 'refs/heads/A' } }
    changeTasks(dir, { action: 'add', item: { id: 'A' } }, { token: first.token })
    for (const action of ['dispatch', 'accept']) manageAttempt(dir, { token: first.token,
      resolve: () => ({ verified: true, action, ...intent }) })
    const checkpoint = withStateLock(dir, () => beginPublisherBatch(dir, ids).checkpoint)
    const manifest = createHash('sha256').update(JSON.stringify(checkpoint)).digest('hex')
    writeJsonAtomic(join(root, 'original'), { ids, checkpoint, manifest, intent })
    const progress = () => withStateLock(dir, () => publisherProgress(dir, ids, checkpoint))
    const before = progress()
    assert.deepEqual([before.unpublished, before.held], [ids, ids])

    // Only the trusted parent supplies private grants, over the child's input pipe.
    const original = currentLease(dir)
    let observedPublisher
    const run = (script, loss, signal) => {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict'
        import { appendFileSync, readFileSync } from 'node:fs'
        import { createHash } from 'node:crypto'
        import * as core from '${new URL('../src/coordinator.mjs', import.meta.url)}'
        import { writeJsonAtomic } from '${new URL('../src/atomic.mjs', import.meta.url)}'
        import { verifyAck } from '${new URL('../src/handoff.mjs', import.meta.url)}'
        import { stageCustody, activateCustody } from '${new URL('../src/recovery-custody.mjs', import.meta.url)}'
        const read = f => JSON.parse(readFileSync(f))
        const { original, expected, loss, observedPublisher } = read(0)
        const { ids, checkpoint, manifest, intent } = read('original')
        const dir = 'state'
        const request = action => ({ ...intent, action, verified: true })
        const progress = () => core.withStateLock(dir, () => core.publisherProgress(dir, ids, checkpoint))
        const stage = to => stageCustody(dir, { expected, to, manifest,
          owner: { instance: to, pid: process.pid }, authorize: prior => loss.signal === 'SIGKILL' &&
            (to === 'second' ? prior.current === 'first' && prior.token === original.token :
              prior.pendingRecovery.owner.pid === loss.pid && prior.pendingRecovery.owner.instance === 'second') })
        ${script}
      `], { cwd: root, input: JSON.stringify({ original, expected: currentLease(dir), loss, observedPublisher }),
        timeout: 10000, encoding: 'utf8' })
      assert.ifError(result.error)
      assert.equal(result.signal, signal, result.stderr)
      if (!signal) assert.equal(result.status, 0, result.stderr)
      return { pid: result.pid, signal: result.signal }
    }
    const publisher = run(`
      core.manageAttempt(dir, { token: original.token, resolve: () => request('publish'),
        compareAndSwap(binding, commit) {
          appendFileSync('effects', binding.operationId + '\\n')
          writeJsonAtomic('head', commit)
          writeJsonAtomic('marker', { binding, commit })
          process.kill(process.pid, 'SIGKILL')
        } })
    `, null, 'SIGKILL')
    observedPublisher = publisher.pid
    const external = () => ['effects', 'head', 'marker'].map(f => readFileSync(join(root, f), 'utf8'))
    const delivered = external()
    assert.equal(delivered[0], 'emit-A\n')
    assert.equal(JSON.parse(delivered[1]), intent.commit)
    assert.deepEqual(JSON.parse(delivered[2]), { binding: intent.binding, commit: intent.commit })
    assert.deepEqual(progress(), before)
    const second = run(`
      const handle = stage('second')
      const ack = { ...handle.offer, lastSeq: progress().lastSeq, openTasks: progress().openTasks }
      assert(verifyAck(ack, handle.offer).ok)
      writeJsonAtomic('ack', ack)
      process.kill(process.pid, 'SIGKILL')
    `, publisher, 'SIGKILL')
    assert.deepEqual(progress(), before)
    assert.equal(currentLease(dir).pendingRecovery.owner.pid, second.pid)
    writeJsonAtomic(join(root, 'stop'), { ...publisher, slot: intent.binding.slot })

    run(`
      const handle = stage('third')
      const p = core.statePaths(dir)
      const state = () => [p.log, p.pointers, p.snapshot, p.availability].map(f =>
        createHash('sha256').update(readFileSync(f)).digest('hex'))
      const activate = ack => activateCustody(dir, { handle, ack,
        validate: held => held.owner.pid === process.pid && held.manifest === manifest })
      const pending = state()
      assert.throws(() => activate(read('ack')), core.LeaseError)
      assert.deepEqual(state(), pending)
      const cut = progress()
      const { token } = activate({ ...handle.offer, lastSeq: cut.lastSeq, openTasks: cut.openTasks })
      const release = proof => core.manageAttempt(dir, { token,
        resolve: () => ({ ...request('release'), disposition: 'stopped', proof }) })
      const confirm = key => core.confirmPublication(dir, { token: key, ids, checkpoint,
        resolve: () => request('confirmPublication'), readReceipt() {
          const marker = read('marker')
          return { ...marker, head: read('head'), marker: marker.commit,
            final: 'APPLIED_FINAL', refused: false, inTransit: false }
        } })
      assert.throws(() => confirm(original.token), core.LeaseError)
      assert.throws(() => release('early'), core.LeaseError)
      assert.equal(confirm(token).status, 'published')
      const recorded = state()
      assert.throws(() => confirm(token))
      assert.throws(() => release(''), /missing release proof/)
      assert.deepEqual(state(), recorded)
      assert.deepEqual([progress().unpublished, progress().held], [[], ids])
      const stop = read('stop')
      assert.equal(stop.signal, 'SIGKILL')
      assert.equal(stop.pid, observedPublisher)
      assert.equal(stop.slot, intent.binding.slot)
      assert.equal(release('observed exit ' + stop.pid).status, 'released')
    `, second, null)
    assert.deepEqual(external(), delivered)
    assert.deepEqual(progress().openTasks, [])
    const rows = readFileSync(statePaths(dir).log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(rows.slice(checkpoint.lastSeq).map(e => e.type), ['attempt_published', 'attempt_released'])
  })
