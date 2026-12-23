import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildModelArgs } from '../src/adapters.mjs'
import { appendEvent } from '../src/events.mjs'
import { runLoop } from '../src/runner.mjs'

test('buildModelArgs emits verified flags per harness', () => {
  assert.deepEqual(buildModelArgs('claude', { model: 'sonnet-5-6', reasoningEffort: 'medium' }), ['--model', 'sonnet-5-6', '--effort', 'medium'])
  assert.deepEqual(buildModelArgs('grok', { model: 'gpt-6.3-astra', reasoningEffort: 'high' }), ['--model', 'gpt-6.3-astra', '--reasoning-effort', 'high'])
  assert.deepEqual(buildModelArgs('codex', { model: 'gpt-6.3-astra', reasoningEffort: 'high' }), ['-m', 'gpt-6.3-astra', '-c', 'model_reasoning_effort=high'])
  assert.deepEqual(buildModelArgs('antigravity', { model: 'flash_lite', reasoningEffort: 'low' }), ['--model=flash_lite'])
  assert.deepEqual(buildModelArgs('claude', null), [])
})

test('runLoop continuous_work_stealing dispatches next task on freed harness BEFORE slow task finishes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-runloop-ws-'))
  const logPath = join(dir, 'events.jsonl')
  try {
    appendEvent(logPath, { type: 'task_created', task: { id: 'slow-1', kind: 'code', effort: 'L', homeHarness: 'claude' } })
    appendEvent(logPath, { type: 'task_created', task: { id: 'fast-1', kind: 'code', effort: 'S', homeHarness: 'antigravity' } })
    appendEvent(logPath, { type: 'task_created', task: { id: 'next-1', kind: 'code', effort: 'S', homeHarness: 'antigravity' } })

    const order = []
    const res = await runLoop({
      logPath,
      config: { harnesses: ['claude', 'antigravity'], capacity: { claude: 1, antigravity: 1 }, wip: 2 },
      budgetsProvider: () => ({
        claude: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 20 } },
        antigravity: { available: true, chunkPolicy: 'L', window5h: { estimatedPct: 20 } }
      }),
      executeTask: async (task, ctx) => {
        order.push(`start:${task.id}:${ctx.harness}:${ctx.modelPolicy?.model || 'none'}`)
        const ms = task.id === 'slow-1' ? 120 : 15
        await new Promise((r) => setTimeout(r, ms))
        order.push(`done:${task.id}`)
        return { ok: true, evidence: `ok on ${ctx.harness}` }
      },
      maxTicks: 10
    })

    assert.equal(res.mode, 'continuous_work_stealing')
    assert.ok(res.finalState.tasks.every((t) => t.status === 'concluida'))
    // Proof: next-1 started AND finished before slow-1 finished!
    const nextStart = order.findIndex((x) => x.startsWith('start:next-1:'))
    const slowDone = order.indexOf('done:slow-1')
    assert.ok(nextStart !== -1 && slowDone !== -1 && nextStart < slowDone, `expected next-1 to start before slow-1 finished, got: ${order.join(', ')}`)
    assert.ok(order.some((x) => x.startsWith('start:slow-1:claude:opus-5-6')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
