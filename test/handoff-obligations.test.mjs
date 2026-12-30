import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, unlinkSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { changeTasks, claimCoordinator, coordinatorStatus, manageAttempt, statePaths } from '../src/coordinator.mjs'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { verifyAck } from '../src/handoff.mjs'

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const read = p => JSON.parse(readFileSync(p, 'utf8'))
function scenario(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-brief-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'first')
  const p = statePaths(dir)
  writeJsonAtomic(p.availability, { ...read(p.availability), harnesses: { first: {}, second: {} } })
  const change = req => changeTasks(dir, req, { token })
  for (const id of ['P', 'R', 'legacy']) change({ action: 'add', item: { id } })
  change({ action: 'start', ids: ['legacy'], harness: 'fixture' })
  const run = (taskId, action, epoch = 1) => manageAttempt(dir, {
    token, compareAndSwap: () => true,
    resolve: () => ({
      verified: true, action, commit: 'c'.repeat(40), evidence: 'test',
      disposition: 'stopped', proof: 'process exited',
      binding: { taskId, operationId: taskId, epoch, harness: 'fixture', slot: taskId + epoch,
        artifact: taskId + epoch, digest: 'd'.repeat(64), base: 'a'.repeat(40), target: 'refs/heads/' + taskId }
    })
  })
  function watch() {
    const call = cmd => spawnSync(process.execPath, [cli, cmd, dir], {
      encoding: 'utf8', env: { ...process.env, TM_LEASE: token }
    })
    assert.equal(call('heartbeat').status, 0)
    const beat = join(dir, 'coordinator-alive.json')
    writeJsonAtomic(beat, { ...read(beat), at: Date.now() - 30 * 60000 })
    const out = call('handoff-watch')
    if (out.status !== 0) throw new Error(out.stderr + out.stdout)
    const { brief } = JSON.parse(out.stdout)
    assert(brief && !brief.includes(token))
    return JSON.parse(brief.split('\n').find(s => s.startsWith('State: ')).slice(7)).openTasks
  }
  return { run, dir, p, watch, token }
}

test('real watcher keeps two locally accepted obligations, once each, alongside legacy work', t => {
  const { run, watch, dir } = scenario(t)
  for (const id of ['P', 'R']) { run(id, 'dispatch'); run(id, 'accept') }
  assert.deepEqual(coordinatorStatus(dir).active.map(x => x.id), ['legacy'])
  assert.deepEqual(watch(), ['P', 'R', 'legacy'])
})

test('publication and slot release clear separate obligations', t => {
  const { run, watch } = scenario(t)
  for (const id of ['P', 'R']) { run(id, 'dispatch'); run(id, 'accept') }
  run('P', 'publish')
  run('R', 'release')
  assert.deepEqual(watch(), ['P', 'R', 'legacy'])
})

test('an old slot survives a completed newer epoch, a released cancellation closes', t => {
  const { run, watch } = scenario(t)
  run('P', 'dispatch')
  for (const action of ['dispatch', 'accept', 'publish', 'release']) run('P', action, 2)
  for (const action of ['dispatch', 'cancel', 'release']) run('R', action)
  assert.deepEqual(watch(), ['P', 'legacy'])
})

test('completed and released work drops out, active managed work is not duplicated', t => {
  const { run, watch } = scenario(t)
  for (const action of ['dispatch', 'accept', 'publish', 'release']) run('P', action)
  run('R', 'dispatch')
  assert.deepEqual(watch(), ['R', 'legacy'])
})

test('uncommitted managed state cannot issue a clean brief', t => {
  const { run, watch, p } = scenario(t)
  run('P', 'dispatch')
  writeJsonAtomic(p.pointers, { ...read(p.pointers), attemptDigestV1: 'uncommitted' })
  assert.throws(watch, /attempt commit unknown/)
})

test('the ACK must carry actual task IDs, even when a different type stringifies identically', () => {
  const expected = { handoffId: 'cut', lastSeq: 6, nextAction: 'verify', openTasks: ['14', 'P'] }
  assert.equal(verifyAck({ ...expected, openTasks: ['P', '14'] }, expected).ok, true)
  for (const openTasks of [[14, 'P'], [['14'], ['P']], ['P', 'P'], ['P']]) {
    assert.equal(verifyAck({ ...expected, openTasks }, expected).ok, false)
  }
})

test('public instructions never use a handoff message as a credential delivery channel', () => {
  const text = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const entry = text('AGENTS.md')
  const takeover = text('skills/turnmesh-handoff/SKILL.md')
  for (const page of [entry, takeover]) {
    assert.doesNotMatch(page, /get it from the handover message|without the handoff id/i)
    assert.match(page, /private channel/)
    assert.match(page, /#234/)
  }
  assert.ok(takeover.indexOf('#234') < takeover.indexOf('## Automated Handoff'))
})

for (const damage of ['missing', 'duplicate', 'torn', 'seal']) {
  test('the watcher refuses an inconsistent legacy cut before emitting: ' + damage, t => {
    const { dir, watch, p, token } = scenario(t)
    const before = read(p.pointers)
    changeTasks(dir, { action: 'start', ids: ['R'], harness: 'fixture', operationId: 'start-R' }, { token })
    const doc = read(p.pointers)
    if (damage === 'missing') unlinkSync(p.pointers)
    if (damage === 'duplicate') writeJsonAtomic(p.pointers, { ...doc, items: [...doc.items, doc.items.at(-1)] })
    if (damage === 'torn') writeJsonAtomic(p.pointers, before)
    if (damage === 'seal') writeJsonAtomic(p.pointers, { ...doc, startDigestV1: 'torn' })
    const readLog = () => readFileSync(p.log, 'utf8')
    const log = readLog()
    assert.throws(watch)
    assert.equal(readLog(), log)
  })
}

test('watcher preserves the last numbered event across a legacy observation', t => {
  const { p, watch } = scenario(t)
  appendFileSync(p.log, '{"seq":90,"type":"note"}\n{"type":"note"}\n')
  assert.deepEqual(watch(), ['legacy'])
  const tail = readFileSync(p.log, 'utf8').trim().split('\n').slice(-3).map(x => JSON.parse(x))
  assert.deepEqual(tail.map(e => e.seq), [91, 92, 93])
  assert.equal(tail[1].detail, 'state at seq 90')
})

test('an ambiguous expected list cannot make a duplicate ACK valid', () => {
  const e = { handoffId: 's', lastSeq: 7, nextAction: 'stop', openTasks: ['L', 'L'] }
  assert.equal(verifyAck(e, e).ok, false)
})

test('a new folder with only handoff observations can withdraw and start its first task', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-first-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'first')
  const p = statePaths(dir)
  writeJsonAtomic(p.availability, { ...read(p.availability), harnesses: { first: {}, second: {} } })
  const call = cmd => {
    const result = spawnSync(process.execPath, [cli, cmd, dir], { encoding: 'utf8', env: { ...process.env, TM_LEASE: token } })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  call('heartbeat')
  const beat = join(dir, 'coordinator-alive.json')
  writeJsonAtomic(beat, { ...read(beat), at: Date.now() - 30 * 60000 })
  assert.equal(call('handoff-watch').to, 'second')
  call('heartbeat')
  assert.equal(call('handoff-watch').withdrawn, 'coordinator_back')
  changeTasks(dir, { action: 'add', item: { id: 'first-task' } }, { token })
  assert.equal(read(p.pointers).items[0].id, 'first-task')
})

for (const type of ['task_dispatched', 'task_completed', 'attempt_published', 'attempt_released', 'attempt_quarantined']) {
  test('watcher rejects an unbound ' + type + ' before appending', t => {
    const { p, watch } = scenario(t)
    const taskId = type.startsWith('task_') ? 'orphan' : 'P'
    appendFileSync(p.log, JSON.stringify({ seq: 90, type, taskId, harness: 'fixture' }) + '\n')
    const before = readFileSync(p.log, 'utf8')
    assert.throws(watch, /unknown task|missing attempt binding/)
    assert.equal(readFileSync(p.log, 'utf8'), before)
  })
}
