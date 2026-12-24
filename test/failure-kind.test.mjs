import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCliAdapter } from '../src/adapters.mjs'
import { appendEvent, projectState, readEvents } from '../src/events.mjs'
import { runLoop } from '../src/runner.mjs'
import { stepOnEvent } from '../src/scheduler.mjs'
import { classifyFailure, FAILURE_KINDS } from '../src/triage.mjs'

const run = (script, opts) => runCliAdapter({ bin: process.execPath, args: ['-e', script], ...opts })

test('the reported kind wins over any words in the text', () => {
  const now = Date.parse('2026-12-24T01:00:00Z')
  for (const failureKind of FAILURE_KINDS) {
    const d = classifyFailure({ status: 'falhou', failureKind, block: 'HTTP 429, please log in, timeout, superseded' }, { now })
    assert.deepEqual([d.category, d.confidence, Boolean(d.nextRetryAt)], [failureKind, 'high', failureKind === 'process_crash'])
  }
  for (const failureKind of ['reconciled_completed', 'superseded', 'unknown', 'constructor', 7, null]) {
    assert.equal(classifyFailure({ status: 'falhou', failureKind, block: 'HTTP 429' }).category, 'rate_limit', `${failureKind} is not a reason a run can report`)
  }
})

test('the adapter reports a kind only when it is certain', () => {
  const kind = (r) => [r.ok, r.failureKind]
  assert.deepEqual(kind(run('')), [true, null])
  assert.deepEqual(kind(run('process.exit(1)')), [false, null])
  assert.deepEqual(kind(run('setTimeout(() => {}, 60000)', { timeoutMs: 200 })), [false, 'timeout_unresponsive'])
  assert.deepEqual(kind(runCliAdapter({ bin: 'turnmesh-no-such-program' })), [false, 'command_not_found'])
  assert.deepEqual(kind(run("process.stdout.write('x'.repeat(5000))", { maxOutputBytes: 1000 })), [false, null])
  const lost = run('', { cwd: join(tmpdir(), 'turnmesh-no-such-folder') })
  assert.deepEqual([...kind(lost), lost.exitCode], [false, null, 1])
  assert.match(lost.error, /working folder does not exist/)
  assert.equal(classifyFailure({ status: 'falhou', block: lost.error }).policy.autoRecover, false, 'retrying cannot help')
  const killed = run("console.error('login'); process.kill(process.pid, 'SIGKILL')")
  assert.deepEqual([...kind(killed), killed.error], [false, 'process_crash', 'killed by SIGKILL'])
})

test('the kind reaches triage through the runner, and only for its own attempt', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-kind-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const logPath = join(dir, 'events.jsonl')
  appendEvent(logPath, { type: 'task_added', task: { id: 'T1', status: 'pronta', kind: 'code', effort: 'S' } })
  await runLoop({
    logPath, maxTicks: 3, config: { harnesses: ['a'], capacity: { a: 1 }, wip: 1 },
    budgetsProvider: () => ({ a: { available: true } }),
    executeTask: async () => ({ ok: false, stderr: 'please log in', failureKind: 'process_crash' })
  })
  const events = readEvents(logPath)
  assert.equal(events.find((e) => e.type === 'task_triaged')?.category, 'process_crash')

  const state = projectState(events)
  const again = [...events, { type: 'task_dispatched', taskId: 'T1', harness: 'a', at: new Date().toISOString() }]
  assert.equal(projectState(again).tasks[0].failureKind, null)
  const failed = { type: 'task_failed', taskId: 'T1', reason: 'HTTP 429' }
  const category = (event) => stepOnEvent(state, event, { harnesses: ['a'] }, { now: Date.now(), budgets: {} }).emitted.find((e) => e.type === 'task_triaged').category
  assert.deepEqual([category(failed), category({ ...failed, failureKind: 'auth_required' })], ['rate_limit', 'auth_required'])
})
