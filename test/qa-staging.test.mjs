import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('CLI qa validate, staging validate, and meta create exit cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-cli-qa-'))
  try {
    const qaFile = join(dir, 'qa.json')
    writeFileSync(qaFile, JSON.stringify({
      id: 'smoke',
      envRef: 'local',
      steps: [{ action: 'goto', target: 'http://127.0.0.1:8770/' }]
    }))
    const qaRes = spawnSync(process.execPath, ['src/cli.mjs', 'qa', 'validate', qaFile], { encoding: 'utf8' })
    assert.equal(qaRes.status, 0)
    assert.equal(JSON.parse(qaRes.stdout).ok, true)

    const stgFile = join(dir, 'stg.json')
    writeFileSync(stgFile, JSON.stringify({
      id: 'bad',
      project: 'turnmesh',
      bootCmd: 'node s.mjs',
      readyCheck: { url: 'http://127.0.0.1:8770/' },
      dataAccess: { mode: 'synthetic-only', allowExternalNet: true, redactPII: true }
    }))
    const stgRes = spawnSync(process.execPath, ['src/cli.mjs', 'staging', 'validate', stgFile], { encoding: 'utf8' })
    assert.equal(stgRes.status, 1)

    const metaRes = spawnSync(process.execPath, ['src/cli.mjs', 'meta', 'create', JSON.stringify({
      id: 'META-T1',
      title: 'Horizon audit',
      harness: 'antigravity',
      targetProjects: ['turnmesh', 'recoturn']
    })], { encoding: 'utf8' })
    assert.equal(metaRes.status, 0)
    assert.equal(JSON.parse(metaRes.stdout).scope, 'cross-project')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runQaScenario runs sequentially, normalizes volatile errors, deduplicates, and always closes driver (TM-103)', async () => {
  const { runQaScenario } = await import('../src/qa.mjs')
  let closed = 0
  const emitted = []
  const known = new Set()
  const scenario = { id: 'sc-1', envRef: 'local', steps: [{ action: 'goto', target: 'http://127.0.0.1:8770/' }] }

  const r1 = await runQaScenario(scenario, {
    driver: { run: async () => { throw new Error('fail at 127.0.0.1:8770 2026-12-24T01:00:00Z') }, close: async () => { closed++ } },
    emitBug: async (b) => emitted.push(b),
    knownDigests: known
  })
  assert.equal(r1.ok, false)
  assert.equal(r1.deduped, false)
  assert.equal(emitted.length, 1)
  assert.equal(closed, 1)

  const r2 = await runQaScenario(scenario, {
    driver: { run: async () => { throw new Error('fail at 127.0.0.1:9999 2026-12-24T02:00:00Z') }, close: async () => { closed++ } },
    emitBug: async (b) => emitted.push(b),
    knownDigests: known
  })
  assert.equal(r2.deduped, true)
  assert.equal(emitted.length, 1)
  assert.equal(closed, 2)
})
