import test from 'node:test'
import assert from 'node:assert/strict'
import { projectState } from '../src/events.mjs'
import { triageTasks } from '../src/triage.mjs'

const now = Date.parse('2026-12-24T01:00:00Z')
const at = (min) => new Date(now + min * 60000).toISOString()
const failures = ['You hit your 5-hour limit', 'not logged in', 'sandbox', 'command not found', 'exit code 1', 'timeout', 'superseded', 'odd']
const retried = (reason, min) => projectState([
  { at: at(-60), type: 'task_added', task: { id: 'x', kind: 'code' } },
  { at: at(-59), type: 'task_dispatched', taskId: 'x', harness: 'a' },
  { at: at(-50), type: 'task_failed', taskId: 'x', reason },
  { at: at(-49), type: 'task_triaged', taskId: 'x', category: 'any', action: 'any', toStatus: 'pronta' },
  { at: at(min), type: 'task_dispatched', taskId: 'x', harness: 'b' }
]).tasks

test('a retry silent past the limit is timed out, whatever failed before', () => {
  for (const reason of failures) {
    const [f] = triageTasks(retried(reason, -30), { now, staleSec: 600 }).findings
    assert.deepEqual([f?.category, f?.harness], ['timeout_unresponsive', 'b'], reason)
    assert.deepEqual(triageTasks(retried(reason, -1), { now, staleSec: 600 }).findings, [], `${reason}: still within the limit`)
  }
})

test('old text on a running task does not hide that it is stale', () => {
  for (const block of failures) {
    const [f] = triageTasks([{ id: 'x', status: 'em_curso', dispatchedAt: at(-30), block }], { now, staleSec: 600 }).findings
    assert.equal(f?.category, 'timeout_unresponsive', block)
  }
  const [failed] = triageTasks([{ id: 'x', status: 'falhou', dispatchedAt: at(-30), block: failures[0] }], { now }).findings
  assert.equal(failed.category, 'rate_limit', 'a failed task is still read by its text')
})

test('a retry is not judged by the earlier attempt\'s transcript or by its notes', () => {
  const events = (runId) => [
    { at: at(-60), type: 'task_added', task: { id: 'x', kind: 'code', note: 'Add a timeout to the client' } },
    { at: at(-59), type: 'task_dispatched', taskId: 'x', harness: 'a', runId: 'r1' },
    { at: at(-50), type: 'task_failed', taskId: 'x', reason: 'exit code 1' },
    { at: at(-30), type: 'task_dispatched', taskId: 'x', harness: 'b', runId }
  ]
  const readTranscript = (t) => ({ ok: true, text: t.runId, steps: 1 })
  const run = (runId, staleSec) => triageTasks(projectState(events(runId)).tasks, { now, staleSec, readTranscript }).findings.map((f) => f.category)
  assert.deepEqual([run(undefined, 600), run('r2', 600), run(undefined, 3600)], [['timeout_unresponsive'], ['reconciled_completed'], []])
})
