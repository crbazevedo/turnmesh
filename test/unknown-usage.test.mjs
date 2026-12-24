import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { empiricalCap } from '../src/budget.mjs'
import { evaluateEvents } from '../src/eval.mjs'
import { appendEvent, knownCount, projectState, readEvents } from '../src/events.mjs'
import { runLoop } from '../src/runner.mjs'
import { planTick } from '../src/scheduler.mjs'

const at = '2026-12-24T01:00:00Z'

test('knownCount tells a reported zero from no report', () => {
  assert.deepEqual([0, 12, '34'].map(knownCount), [0, 12, 34])
  for (const v of [undefined, null, '', ' ', 'many', NaN, -1, Infinity, true, []]) assert.equal(knownCount(v), null, String(v))
})

test('totals and averages use only tasks that reported usage', () => {
  const done = (id, usage) => [{ type: 'task_added', at, task: { id, kind: 'code', harness: 'a' } }, { type: 'task_dispatched', at, taskId: id, harness: 'a' }, { type: 'task_completed', at, taskId: id, ...usage }]
  const stats = (events) => projectState(events).stats['a:code']
  const unknown = done('1', { tokens: null, measured: false })
  assert.deepEqual([stats(unknown).totalTokens, stats(unknown).tokensMeasured, evaluateEvents(unknown).leaderboard[0].avgTokens], [null, 0, null])
  assert.equal(stats(done('1', {})).totalTokens, null, 'older event without the field')
  const mixed = [...unknown, ...done('2', { tokens: 100 }), ...done('3', { tokens: 0 })]
  assert.deepEqual([stats(mixed).done, stats(mixed).totalTokens, stats(mixed).tokensMeasured, evaluateEvents(mixed).leaderboard[0].avgTokens], [3, 100, 2, 50])
})

test('an outage without usage numbers is unmeasured and leaves the estimate alone', () => {
  const limit = (usage) => projectState([{ type: 'harness_unavailable', at, harness: 'a', reason: 'rate_limit', ...usage }]).limits[0]
  const none = limit({})
  assert.deepEqual([none.window5hTokens, none.window5hMessages, none.measured], [null, null, false])
  const zero = limit({ window5hTokens: 0, window5hMessages: 0 })
  assert.deepEqual([zero.window5hTokens, zero.window5hMessages, zero.measured], [0, 0, undefined])
  assert.equal(empiricalCap([none], 'a'), null)
  const both = empiricalCap([limit({ window5hTokens: 100 }), limit({ window5hTokens: 300, window5hMessages: 8 })], 'a')
  assert.deepEqual([both.tokens, both.messages], [200, 8])
  assert.equal(empiricalCap([limit({ window5hTokens: 100 })], 'a').messages, null)
})

test('runLoop marks unreported usage on successful, failed and crashed tasks', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-usage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'events.jsonl')
  const results = { silent: { ok: true }, zero: { ok: true, tokens: 0 }, failed: { ok: false, error: 'x', tokens: 7 }, crashed: null }
  for (const id of Object.keys(results)) appendEvent(log, { type: 'task_added', task: { id, title: id, kind: 'review', effort: 'S' } })
  await runLoop({
    logPath: log, maxTicks: 1, config: { wip: 4, harnesses: ['a'], capacity: { a: 4 } },
    budgetsProvider: () => ({ a: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 10 } } }),
    executeTask: async (task) => { if (!results[task.id]) throw new Error('boom'); return results[task.id] }
  })
  const end = Object.fromEntries(readEvents(log).filter((e) => ['task_completed', 'task_failed'].includes(e.type)).map((e) => [e.taskId, [e.tokens, e.measured]]))
  assert.deepEqual(end, { silent: [null, false], zero: [0, undefined], failed: [7, undefined], crashed: [null, false] })
})

test('an outage the scheduler reads from an error message is marked unmeasured', () => {
  const task = { id: 't', title: 't', kind: 'code', effort: 'S', harness: 'a', homeHarness: 'a', status: 'falhou', attempts: 1, dependsOn: [], block: 'You hit your 5-hour limit', updatedAt: at, dispatchedAt: at }
  const { emitted } = planTick({ tasks: [task], stats: {} }, { harnesses: ['a'], capacity: { a: 1 }, wip: 1 }, { now: Date.parse(at) + 1000, budgets: { a: { available: false, chunkPolicy: 'none' } } })
  assert.equal(emitted.find((e) => e.type === 'harness_unavailable').measured, false)
})
