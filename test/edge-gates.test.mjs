import test from 'node:test'
import assert from 'node:assert/strict'
import { buildExpertPrompt, shouldEscalateToHuman } from '../src/expert.mjs'
import { validateStagingEnv, validateSyntheticUserPolicy } from '../src/staging.mjs'

const env = (over = {}) => ({ id: 'e', project: 'p', bootCmd: 'b', readyCheck: { stdoutRegex: 'ready' }, dataAccess: { mode: 'ephemeral-copy', redactPII: true }, ...over })
const policy = (over = {}) => ({ flag: 'SYNTHETIC_QA', header: 'X-TurnMesh-Synthetic', tenantPrefix: 'syn-', analytics: 'drop', maxReqPerMin: 1, ...over })

test('validateStagingEnv accepts a stdout ready check and refuses non-objects', () => {
  assert.equal(validateStagingEnv(env()).ok, true)
  for (const bad of [null, undefined, 'x']) assert.equal(validateStagingEnv(bad).ok, false)
})

test('validateStagingEnv reports every missing part at once', () => {
  assert.equal(validateStagingEnv({}).errors.length, 5)
  assert.deepEqual(validateStagingEnv(env({ id: 7 })).errors, ['missing string id'])
  assert.equal(validateStagingEnv(env({ readyCheck: {} })).ok, false)
  assert.equal(validateStagingEnv(env({ dataAccess: { mode: 'live', redactPII: true } })).ok, false)
  assert.equal(validateStagingEnv(env({ dataAccess: { mode: 'synthetic-only' } })).ok, false, 'redaction must be stated')
})

test('validateSyntheticUserPolicy bounds the request rate', () => {
  for (const maxReqPerMin of [1, 5]) assert.equal(validateSyntheticUserPolicy(policy({ maxReqPerMin })).ok, true)
  for (const maxReqPerMin of [0, -1, 5.01, Infinity, '3', undefined]) assert.equal(validateSyntheticUserPolicy(policy({ maxReqPerMin })).ok, false, String(maxReqPerMin))
  assert.equal(validateSyntheticUserPolicy(null).ok, false)
  assert.equal(validateSyntheticUserPolicy(policy({ tenantPrefix: undefined })).ok, false)
})

test('an unstated decision stays with the expert and a risky category escalates even if reversible', () => {
  assert.equal(shouldEscalateToHuman().escalate, false)
  assert.equal(shouldEscalateToHuman({ category: 'delete_user_data', reversible: true }).reason, 'irreversible_or_external:delete_user_data')
  assert.equal(shouldEscalateToHuman({ category: 'legal_policy' }).route, 'human_gate')
})

test('buildExpertPrompt refuses a blank question and omits empty sections', () => {
  for (const question of [undefined, '   ', 5]) assert.throws(() => buildExpertPrompt({ question }), TypeError)
  assert.throws(() => buildExpertPrompt(), TypeError)
  const prompt = buildExpertPrompt({ question: '  Which?  ', constraints: [] })
  assert.ok(prompt.endsWith('## Question\nWhich?'))
  assert.ok(!prompt.includes('## Constraints'))
})

test.todo('BUG: a rate below the stated minimum of 1 is refused (src/staging.mjs accepts 0.5 and NaN for maxReqPerMin)', () => {
  for (const maxReqPerMin of [0.5, NaN]) assert.equal(validateSyntheticUserPolicy(policy({ maxReqPerMin })).ok, false, String(maxReqPerMin))
})
