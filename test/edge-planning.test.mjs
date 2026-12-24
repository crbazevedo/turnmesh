import test from 'node:test'
import assert from 'node:assert/strict'
import { planAdaptiveChunks, splitTask } from '../src/chunker.mjs'
import { evaluateEvents } from '../src/eval.mjs'
import { computeWaveDigest } from '../src/retro.mjs'

const task = (over = {}) => ({ id: 'T', title: 'Do it', status: 'pronta', effort: 'L', ...over })

test('splitTask chains three chunks and only the first inherits the dependencies', () => {
  const chunks = splitTask(task({ dependsOn: ['A'] }))
  assert.deepEqual(chunks.map((c) => [c.id, c.dependsOn]), [['T--spec', ['A']], ['T--impl', ['T--spec']], ['T--verify', ['T--impl']]])
  assert.deepEqual(chunks.map((c) => c.harness), [null, null, null])
})

test('splitTask uses the default plan for fewer than two subtasks and numbers unnamed ones', () => {
  assert.equal(splitTask(task({ subtasks: [{ suffix: 'only' }] })).length, 3)
  const chunks = splitTask(task({ subtasks: [{}, {}] }))
  assert.deepEqual(chunks.map((c) => [c.id, c.title]), [['T--1', 'Do it [1]'], ['T--2', 'Do it [2]']])
})

test('planAdaptiveChunks does nothing without a usable policy or when splitting is off', () => {
  for (const budgets of [{}, { a: {} }, { a: { chunkPolicy: 'none' } }]) assert.deepEqual(planAdaptiveChunks([task()], budgets), [])
  assert.deepEqual(planAdaptiveChunks([task()], { a: { chunkPolicy: 'S' } }, { allowSplit: false }), [])
})

test('planAdaptiveChunks leaves alone what fits, is not ready or is already a chunk', () => {
  const budgets = { a: { chunkPolicy: 'M' } }
  const tasks = [task({ effort: 'M' }), task({ effort: 'S' }), task({ effort: undefined }), task({ status: 'em_curso' }), task({ parentId: 'P' })]
  assert.deepEqual(planAdaptiveChunks(tasks, budgets), [])
  assert.equal(planAdaptiveChunks([task()], budgets)[0].chunks[0].effort, 'M')
  assert.equal(planAdaptiveChunks([task({ effort: 'M' })], { a: { chunkPolicy: 'S' } })[0].chunks[0].effort, 'S')
})

test('evaluateEvents of an empty log reports unknown first-pass rate as null', () => {
  const r = evaluateEvents([])
  assert.deepEqual([r.tasksTotal, r.tasksCompleted, r.firstPassRate, r.reworkRate, r.leaderboard], [0, 0, null, 0, []])
})

test('computeWaveDigest copes with no roadmap and leaves archived stories out', () => {
  for (const none of [undefined, null, {}, { stories: 'x' }]) {
    const d = computeWaveDigest(none, { now: '2026-01-01T00:00:00Z' })
    assert.deepEqual([d.total, d.completionPct, d.bottlenecks], [0, 0, []])
  }
  const d = computeWaveDigest({ stories: [null, { id: 'bug-1', status: 'arquivada' }, { id: 'bug-2', status: 'concluida' }] })
  assert.deepEqual([d.total, d.bugsTotal, d.bugsClosed, d.completionPct], [1, 1, 1, 100])
})

test('a dependency that is done or unknown is not a bottleneck', () => {
  const d = computeWaveDigest({ stories: [{ id: 'A', status: 'concluida' }, { id: 'B', status: 'pronta', dependsOn: ['A', 'ghost'] }] })
  assert.deepEqual(d.bottlenecks, [])
})

test.todo('BUG: 199 of 200 done is not 100% (src/retro.mjs:18 rounds up, the roadmap view caps at 99)', () => {
  const stories = Array.from({ length: 200 }, (_, i) => ({ id: `S${i}`, status: i ? 'concluida' : 'pronta' }))
  assert.equal(computeWaveDigest({ stories }).completionPct, 99)
})

test.todo('BUG: a null story next to a dependency does not crash the digest (src/retro.mjs, the find over all stories)', () => {
  computeWaveDigest({ stories: [null, { id: 'B', status: 'pronta', dependsOn: ['A'] }] })
})

test.todo('BUG: unnamed subtasks get no "undefined" in their prompt (src/chunker.mjs, the default prompt)', () => {
  assert.doesNotMatch(splitTask(task({ subtasks: [{}, {}] }))[0].prompt, /undefined/)
})
