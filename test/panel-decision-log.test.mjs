import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decide, loadDecisions } from '../src/decide.mjs'
import { createReader } from '../src/panel.mjs'

const at = '2027-01-01T12:00:00.000Z'
const now = () => Date.parse(at)
const decisions = loadDecisions(fileURLToPath(new URL('../kb/decisions.json', import.meta.url)))
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-reader-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'decisions.jsonl')
  const reader = createReader({ dir, now })
  const read = () => reader.state().decisions
  const write = rows => writeFileSync(log, rows.map(x => JSON.stringify(x)).join('\n') + '\n{')
  return { dir, log, read, write }
}

test('C1: one offline model answer keeps its quoted cost, even on repeated reads', async t => {
  const { log, read } = fixture(t)
  const args = { decisions, name: 'failure-cause', input: { note: 'PRIVATE_INPUT' }, log, now }
  const result = await decide({ ...args, key: 'stand-in', fetchFn: async () => ({
    ok: true, status: 200, json: async () => ({
      model: decisions.provider.model,
      answers: [{ name: args.name, type: 'choice', value: 'timeout', confidence: 0.9, probabilities: [{ value: 'timeout', probability: 0.9 }] }],
      usage: { input_tokens: 1000, output_tokens: 10, total_tokens: 1010, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } }
    })
  }) })
  assert.equal(result.by, 'model')
  const bytes = readFileSync(log)
  const d = read()
  assert.deepEqual([d.total, d.today, d.unpriced, d.pending], [1, 1, 0, 0])
  assert.ok(Math.abs(d.costToday - 0.0001) < 1e-12)
  assert.equal(d.recent[0].answer, 'timeout')
  assert.equal(d.recent[0].ok, true)
  assert.equal(d.recent[0].rule, result.ruleAnswer)
  assert.deepEqual(d.byAsker, [['not recorded', 1]])
  assert.deepEqual(read(), d)
  assert.deepEqual(readFileSync(log), bytes)
  await decide({ ...args, key: '', fetchFn: () => assert.fail('unexpected send') })
  const next = read()
  assert.equal(next.total, 2)
  assert.equal(next.recent[0].cost_usd, 0)
  assert.equal(next.recent[0].by, 'rule')
  assert.equal(next.compared, 0)
  assert.ok(!JSON.stringify(next).includes('PRIVATE_INPUT'))
})

test('C2: separate pending reservations, replayed replies, contradictory answers and unknown prices', t => {
  const { write, read } = fixture(t)
  const r = { at, question: 'next', id: 'a', type: 'decision_reserved', reservedUsd: 9 }
  const a = { at, question: 'next', id: 'a', type: 'decision_answered', answer: 'yes', costUsd: null, by: 'rule' }
  write([r, r])
  assert.deepEqual([read().pending, read().total, read().unpriced, read().costToday], [1, 0, 0, null])
  write([r, a, a, r, { ...r, id: 'b' }])
  assert.deepEqual([read().pending, read().total, read().unpriced, read().costToday], [1, 1, 1, null])
  write([a, { ...a, answer: 'no', costUsd: 5 }])
  assert.deepEqual([read().total, read().conflicts, read().costToday], [0, 1, null])
})

test('C3: retain legacy comparisons, restrict recent fields and skip unrelated or unreadable rows', t => {
  const { write, read } = fixture(t)
  const privateFields = { input: 'HIDDEN', input_sha256: 'HIDDEN', probabilities: ['HIDDEN'], extra: 'HIDDEN', token: 'HIDDEN', error: 'HIDDEN' }
  const legacy = { at, question: 'Q', cost_usd: 0.2, ok: true, asked_by: 'review', project: 'demo', agrees: false, answer: false, ...privateFields }
  write([null, {}, { type: 'other', question: 'X' }, legacy, { ...legacy, agrees: true, cost_usd: null },
    { type: 'decision_answered', id: 'n', question: 'Q', at, costUsd: 0.3, answer: 'go', by: 'model', ...privateFields }])
  const d = read()
  assert.deepEqual([d.total, d.today, d.costToday, d.unpriced, d.compared, d.agreed], [3, 3, 0.5, 1, 2, 1])
  assert.equal(d.recent[1].project, 'demo')
  assert.equal(d.recent[1].answer, false)
  assert.doesNotMatch(JSON.stringify(d), /HIDDEN/)
})

test('C2: host calendar, malformed answers, and a priced zero alongside an unknown', t => {
  const { write, read } = fixture(t)
  const tomorrow = new Date(now())
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(0, 0, 0, 0)
  const a = { at, id: 'one', question: 'Q', type: 'decision_answered', answer: 'hold', by: 'person', costUsd: 0 }
  write([a, { ...a, seq: 99 }, { ...a, id: 'two', costUsd: -1 }, { ...a, id: 'three', costUsd: 2, at: tomorrow.toISOString() },
    { ...a, id: 'bad', answer: { value: 'private' } }, { ...a, id: '' }, { ...a, at: 'bad' }])
  const d = read()
  assert.deepEqual([d.total, d.today, d.unpriced, d.costToday], [3, 2, 1, 0])
  assert.equal(d.recent[1].cost_usd, null)
  assert.equal(d.recent[2].by, 'person')
})

test('C2: a skipped midnight does not shift the following daily cutoff', t => {
  const previous = process.env.TZ
  t.after(() => {
    if (previous == null) delete process.env.TZ
    else process.env.TZ = previous
  })
  process.env.TZ = 'America/Santiago'
  const { dir, write } = fixture(t)
  const answer = { type: 'decision_answered', id: 'a', question: 'Q', answer: 'yes', costUsd: 1 }
  write([{ ...answer, at: '2024-09-09T03:30:00Z' }])
  const readAt = time => createReader({ dir, now: () => Date.parse(time) }).state().decisions
  const before = readAt('2024-09-08T14:00:00Z')
  assert.deepEqual([before.today, before.costToday], [0, null])
  assert.equal(readAt('2024-09-09T06:00:00Z').costToday, 1)
})

test('C3: the tooltip reports only the observed count for this example', async () => {
  const { runInNewContext } = await import('node:vm')
  const page = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  const code = page.slice(page.indexOf('function decTip(')).split('\n}')[0] + '\n}'
  const decisions = { total: 1, byQuestion: [['Q', 1]], compared: 0 }
  const tip = () => runInNewContext(code + '\ndecTip("next_story")', {
    STATE: { decisions }, DECISION_POINTS: [{ id: 'next_story', label: 'Next story', serves: 'coordinator' }], esc: String
  })
  assert.match(tip(), /0 records/)
  decisions.byQuestion = [['next_story', 1]]
  assert.match(tip(), /1 record/)
  assert.doesNotMatch(tip(), /compared/)
})
