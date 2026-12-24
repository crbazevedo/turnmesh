import test from 'node:test'
import assert from 'node:assert/strict'
import { createBugReport, prioritizeBugs } from '../src/intake.mjs'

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
