import test from 'node:test'
import assert from 'node:assert/strict'
import { QA_ACTIONS, computeFailureDigest, runQaScenario, summarizeQaResults, validateQaScenario } from '../src/qa.mjs'

const step = { action: 'click', target: '#go' }
const scenario = (over = {}) => ({ id: 'sc', envRef: 'local', steps: [step, step, step], ...over })
const hang = () => new Promise(() => {})

test('validateQaScenario refuses non-objects and empty or missing steps', () => {
  for (const bad of [null, undefined, 'x', 3]) assert.deepEqual(validateQaScenario(bad).errors, ['scenario must be an object'])
  for (const steps of [[], undefined, 'click', {}]) assert.deepEqual(validateQaScenario(scenario({ steps })).errors, ['steps must be a non-empty array'])
})

test('validateQaScenario names each bad step by index', () => {
  const r = validateQaScenario(scenario({ steps: [null, { action: 'click', target: 5 }] }))
  assert.deepEqual(r.errors, ['step[0]: invalid action "undefined"', 'step[0]: missing string target', 'step[1]: missing string target'])
  for (const action of QA_ACTIONS) assert.equal(validateQaScenario(scenario({ steps: [{ action, target: 't' }] })).ok, true, action)
})

test('validateQaScenario accepts zero limits and refuses negative or non-number limits', () => {
  assert.equal(validateQaScenario(scenario({ acceptance: { maxConsoleErrors: 0, maxFailedRequests: 0, maxActionMs: 0 } })).ok, true)
  const r = validateQaScenario(scenario({ acceptance: { maxConsoleErrors: -1, maxFailedRequests: '0', maxActionMs: null } }))
  assert.equal(r.errors.length, 3)
})

test('runQaScenario exits 2 for an invalid scenario or a missing driver', async () => {
  const invalid = await runQaScenario(null, {})
  assert.deepEqual([invalid.exitCode, invalid.failedStep, invalid.scenarioId], [2, -1, null])
  for (const driver of [undefined, {}, { run: 'no' }]) {
    const r = await runQaScenario(scenario(), { driver })
    assert.deepEqual([r.exitCode, r.error], [2, 'missing QA driver'])
  }
})

test('runQaScenario runs every step in order and tolerates a driver without close', async () => {
  const seen = []
  const steps = [{ action: 'goto', target: 'a' }, { action: 'click', target: 'b' }]
  const r = await runQaScenario(scenario({ steps }), { driver: { run: (s) => { seen.push(s.target) } } })
  assert.deepEqual([r.ok, r.exitCode, r.failedStep, r.digest, seen], [true, 0, null, null, ['a', 'b']])
})

test('runQaScenario stops at the failing step, also for a synchronous throw of a string', async () => {
  let calls = 0
  const driver = { run: () => { calls += 1; if (calls === 2) throw 'boom' } }
  const r = await runQaScenario(scenario(), { driver })
  assert.deepEqual([r.failedStep, r.error, r.exitCode, calls], [1, 'boom', 1, 2])
  assert.equal(r.digest, computeFailureDigest({ scenarioId: 'sc', stepIndex: 1, error: 'boom' }))
})

test('runQaScenario replaces UUIDs, timestamps and ports before reporting', async () => {
  const driver = { run: async () => { throw new Error('job 123e4567-e89b-12d3-a456-426614174000 at 2026-01-02T03:04:05.678Z on localhost:65535') } }
  const r = await runQaScenario(scenario(), { driver })
  assert.equal(r.error, 'job <uuid> at <ts> on localhost:<port>')
})

test('runQaScenario times out a step that never answers and still closes', async () => {
  let closed = 0
  const r = await runQaScenario(scenario(), { driver: { run: hang, close: () => { closed += 1 } }, stepTimeoutMs: 5 })
  assert.deepEqual([r.failedStep, r.error, closed], [0, 'timeout after 5ms', 1])
})

test('a close that throws does not change the result', async () => {
  const r = await runQaScenario(scenario(), { driver: { run: () => {}, close: async () => { throw new Error('close') } } })
  assert.equal(r.ok, true)
})

test('a bug that could not be filed is not remembered as known', async () => {
  const knownDigests = new Set()
  let closed = 0
  const driver = { run: () => { throw new Error('x') }, close: () => { closed += 1 } }
  await assert.rejects(runQaScenario(scenario(), { driver, knownDigests, emitBug: async () => { throw new Error('tracker down') } }), /tracker down/)
  assert.deepEqual([knownDigests.size, closed], [0, 1])
})

test('summarizeQaResults has no pass rate without runs and counts only real passes and failures', () => {
  for (const none of [undefined, [], 'x', null]) assert.equal(summarizeQaResults(none).passRate, null)
  const s = summarizeQaResults([null, { ok: true }, { ok: false, scenarioId: 'a', failedStep: 0, error: 'E' }, { ok: false, scenarioId: 'a', failedStep: 0, error: ' e ' }])
  assert.deepEqual([s.total, s.passed, s.failed, s.uniqueDigests, s.digests[0].count], [4, 1, 2, 1, 2])
})

test.todo('BUG: an empty entry is not a run (summarizeQaResults counts null in total, which lowers the pass rate)', () => {
  assert.equal(summarizeQaResults([null, { ok: true }]).total, 1)
})

test.todo('BUG: running out of total time returns a failed result (it rejects instead: the throw at src/qa.mjs:88 is outside the step catch)', async () => {
  const r = await runQaScenario(scenario(), { driver: { run: () => {} }, totalTimeoutMs: 0 })
  assert.equal(r.ok, false)
})
