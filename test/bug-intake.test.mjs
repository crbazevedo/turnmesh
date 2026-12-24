import test from 'node:test'
import assert from 'node:assert/strict'
import { createBugReport, prioritizeBugs, shouldTriggerProactive } from '../src/intake.mjs'

test('createBugReport and prioritizeBugs rank severities and flag immediate escalation', () => {
  const b2 = createBugReport({ id: 'BUG-2', title: 'Minor alignment', severity: 'sev3', project: 'turnmesh' })
  const b0 = createBugReport({
    id: 'BUG-0',
    title: 'Watchdog skipped loop-policy',
    severity: 'sev0',
    project: 'turnmesh',
    reproSteps: ['Let backlog become empty', 'Observe passive panel=200 heartbeats'],
    githubIssueUrl: 'https://github.com/crbazevedo/turnmesh/issues/44'
  })
  const b1 = createBugReport({ id: 'BUG-1', title: 'Playwright timeout', severity: 'sev1', project: 'recoturn' })

  assert.equal(b0.priority, 'P0')
  assert.equal(b0.criticality, 'critical')
  assert.equal(b0.escalateImmediate, true)
  assert.equal(b2.escalateImmediate, false)

  const ordered = prioritizeBugs([b2, b1, b0])
  assert.deepEqual(ordered.map((b) => b.id), ['BUG-0', 'BUG-1', 'BUG-2'])
})

test('createBugReport normalizes S0..S3 aliases into sev0..sev3 (TM-108)', () => {
  assert.equal(createBugReport({ id: 'B0', title: 'Outage', severity: 'S0' }).severity, 'sev0')
  assert.equal(createBugReport({ id: 'B1', title: 'High', severity: 's1' }).severity, 'sev1')
  assert.equal(createBugReport({ id: 'B3', title: 'Low', severity: 'S3' }).severity, 'sev3')
  assert.equal(createBugReport({ id: 'BX', title: 'Unknown', severity: 'weird' }).severity, 'sev2')
})

test('shouldTriggerProactive fires early below lowWatermark to prevent empty-backlog stall (TM-105)', () => {
  const res = shouldTriggerProactive({ tasks: [{ id: 't1', status: 'pronta' }] }, { lowWatermark: 2 })
  assert.equal(res.trigger, true)
  assert.equal(res.reason, 'below_low_watermark')
  assert.equal(res.ready, 1)

  const ok = shouldTriggerProactive(
    { tasks: [{ id: 't1', status: 'pronta' }, { id: 't2', status: 'pronta' }, { id: 't3', status: 'pronta' }] },
    { lowWatermark: 2 }
  )
  assert.equal(ok.trigger, false)
})
