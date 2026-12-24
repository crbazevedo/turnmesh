import test from 'node:test'
import assert from 'node:assert/strict'
import { computeFailureDigest, validateQaScenario } from '../src/qa.mjs'
import { validateStagingEnv, validateSyntheticUserPolicy } from '../src/staging.mjs'

test('validateQaScenario validates qa-scenario.v1 and rejects invalid actions', () => {
  const ok = validateQaScenario({
    id: 'panel-roadmap-search',
    envRef: 'turnmesh-local',
    viewport: { width: 1280, height: 800 },
    steps: [
      { action: 'goto', target: 'http://127.0.0.1:8770/' },
      { action: 'assertVisible', target: '#rmSearchInput' }
    ],
    acceptance: { maxConsoleErrors: 0, maxFailedRequests: 0, maxActionMs: 2000 }
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.errors.length, 0)

  const bad = validateQaScenario({ id: 'x', envRef: 'e', steps: [{ action: 'magic', target: 'body' }] })
  assert.equal(bad.ok, false)
  assert.match(bad.errors[0], /invalid action/)
})

test('computeFailureDigest is deterministic and normalizes casing/whitespace', () => {
  const d1 = computeFailureDigest({ scenarioId: 's1', stepIndex: 2, error: ' Timeout waiting ' })
  const d2 = computeFailureDigest({ scenarioId: 's1', stepIndex: 2, error: 'timeout waiting' })
  assert.equal(d1, d2)
  assert.equal(d1.length, 16)
})

test('validateStagingEnv and validateSyntheticUserPolicy enforce safety guardrails', () => {
  const envOk = validateStagingEnv({
    id: 'turnmesh-panel',
    project: 'turnmesh',
    bootCmd: 'node painel/server.mjs',
    readyCheck: { url: 'http://127.0.0.1:8770/', timeoutMs: 5000 },
    dataAccess: { mode: 'synthetic-only', allowExternalNet: false, redactPII: true }
  })
  assert.equal(envOk.ok, true)

  const envUnsafe = validateStagingEnv({
    id: 'bad',
    project: 'turnmesh',
    bootCmd: 'node x',
    readyCheck: { url: 'http://127.0.0.1:8770/' },
    dataAccess: { mode: 'synthetic-only', allowExternalNet: true, redactPII: false }
  })
  assert.equal(envUnsafe.ok, false)
  assert.equal(envUnsafe.errors.length, 2)

  const synOk = validateSyntheticUserPolicy({
    flag: 'SYNTHETIC_QA',
    header: 'X-TurnMesh-Synthetic',
    tenantPrefix: 'syn-eval',
    analytics: 'drop',
    maxReqPerMin: 5
  })
  assert.equal(synOk.ok, true)

  const synBad = validateSyntheticUserPolicy({
    flag: 'OTHER',
    header: 'X-Foo',
    tenantPrefix: 'prod-',
    analytics: 'send',
    maxReqPerMin: 100
  })
  assert.equal(synBad.ok, false)
  assert.equal(synBad.errors.length, 5)
})
