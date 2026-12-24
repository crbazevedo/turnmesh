import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkDecisions, decide, loadDecisions, spentToday } from '../src/decide.mjs'
import { readEvents } from '../src/events.mjs'

const file = fileURLToPath(new URL('../kb/decisions.json', import.meta.url))
const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'turnmesh-decide-'))
test.after(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const newLog = () => join(root, String(n += 1), 'events.jsonl')

const KEY = 'fake-key-for-tests'
const INPUT = { exitCode: 1, note: 'the marker ZEBRA' }
const usage = (input = 1000, cached = 0, written = 0) => ({ input_tokens: input, output_tokens: 10, total_tokens: input + 10, input_tokens_details: { cached_tokens: cached, cache_write_tokens: written } })
const send = (body) => ({ ok: true, status: 200, json: async () => body })
const answered = (answer, more = {}) => send({ model: 'gpt-6-luna', answers: [answer], usage: usage(), ...more })
const choice = (value, confidence) => ({ name: 'failure-cause', type: 'choice', value, confidence, probabilities: [{ value, probability: confidence }] })
const reply = (value, confidence, more) => answered(choice(value, confidence), more)
/** Asks through a fake provider that keeps what it was sent. */
async function ask({ respond = () => reply('timeout', 0.9), log = newLog(), ...more } = {}) {
  const calls = []
  const fetchFn = async (url, init) => { calls.push({ url, init }); return respond(init) }
  const res = await decide({ decisions: loadDecisions(file), name: 'failure-cause', input: INPUT, key: KEY, fetchFn, log, ...more })
  return { res, calls, log }
}

test('a sure answer is the model\'s, recorded with its figures and without the input or the key', async () => {
  const { res, calls, log } = await ask()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.openai.com/v1/decisions')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`)
  const q = loadDecisions(file).questions[0], body = JSON.parse(calls[0].init.body)
  assert.deepEqual(Object.keys(body), ['model', 'questions', 'input'])
  assert.equal(body.model, 'gpt-6-luna')
  assert.deepEqual(body.questions, [{ name: q.name, type: 'choice', instructions: body.questions[0].instructions, choices: q.choices }])
  assert.ok(body.questions[0].instructions.startsWith(q.instructions))
  assert.deepEqual(body.input, [{ role: 'user', content: [{ type: 'input_json', data: INPUT }] }])
  assert.equal(calls[0].init.redirect, 'error')
  assert.ok(calls[0].init.signal instanceof AbortSignal)
  assert.deepEqual([res.by, res.answer, res.ruleAnswer, res.reason, res.confidence, res.version], ['model', 'timeout', 'none_of_these', null, 0.9, 1])
  assert.deepEqual([res.inputTokens, res.outputTokens], [1000, 10])
  assert.ok(Math.abs(res.costUsd - 0.0001) < 1e-12)
  assert.ok(res.latencyMs >= 0)
  assert.deepEqual(readEvents(log).map((e) => e.type), ['decision_reserved', 'decision_answered'])
  const text = readFileSync(log, 'utf8')
  for (const secret of ['ZEBRA', KEY]) assert.ok(!text.includes(secret), secret)
})

test('the rule answers when the model is unsure, late, refused or unreadable, with one request each', async () => {
  const cases = [
    ['unsure', () => reply('timeout', 0.5)],
    ['timeout', () => { throw new DOMException('late', 'TimeoutError') }],
    ['network', () => { throw new Error(`refused ${KEY} ${INPUT}`) }],
    ['key_refused', () => ({ ok: false, status: 401 })],
    ['http_500', () => ({ ok: false, status: 500 })],
    ['answer_unreadable', () => reply('something_else', 0.99)],
    ['answer_unreadable', () => reply('timeout', 7)],
    ['answer_unreadable', () => send({ model: 'gpt-6-luna', usage: usage() })],
    ['answer_unreadable', () => answered({ ...choice('timeout', 0.9), name: 'another' })],
    ['answer_unreadable', () => answered({ ...choice('timeout', 0.9), probabilities: undefined })],
    ['answer_unreadable', () => answered({ name: 'failure-cause', type: 'predicate', probability: 0.9 })],
    ['answer_unreadable', () => reply('timeout', 0.9, { usage: undefined })],
    ['withheld', () => answered({ name: 'failure-cause', type: 'refusal' })],
    ['wrong_model', () => reply('timeout', 0.9, { model: 'gpt-6-luna-mini' })],
    ['wrong_model', () => send(null)]
  ]
  for (const [reason, respond] of cases) {
    const { res, calls, log } = await ask({ respond })
    assert.deepEqual([res.reason, res.by, res.answer, calls.length], [reason, 'rule', 'none_of_these', 1], reason)
    const text = readFileSync(log, 'utf8')
    assert.ok(!text.includes(KEY) && !text.includes('ZEBRA'), reason)
  }
})

test('cached tokens have their own price, and cache writes or a long input leave the cost unknown', async () => {
  const run = async (u, more = {}) => (await ask({ respond: () => reply('timeout', 0.9, { usage: u, ...more }) })).res
  assert.ok(Math.abs((await run(usage(1000, 400))).costUsd - 0.000064) < 1e-12)
  assert.ok(Math.abs((await run(usage(32000))).costUsd - 0.0032) < 1e-12)
  for (const u of [usage(1000, 0, 1), usage(32001)]) {
    const res = await run(u)
    assert.deepEqual([res.by, res.costUsd], ['model', null])
  }
  const dated = await run(usage(), { model: 'gpt-6-luna-2026-12-01' })
  assert.deepEqual([dated.by, dated.model], ['model', 'gpt-6-luna-2026-12-01'])
  assert.equal(loadDecisions(file).dailyLimitUsd, 0.01)
})

test('an input that is not a filled object is refused', async () => {
  for (const input of ['text', '', null, [], {}, 3]) await assert.rejects(ask({ input }), /JSON object/, JSON.stringify(input))
})

test('a real timeout aborts the request', async () => {
  const decisions = loadDecisions(file)
  decisions.questions[0].timeoutMs = 100
  // The timer keeps the process alive: the one behind AbortSignal.timeout does not.
  const respond = (init) => new Promise((_, reject) => {
    const hold = setTimeout(reject, 5000, new Error('never aborted'))
    init.signal.addEventListener('abort', () => { clearTimeout(hold); reject(init.signal.reason) })
  })
  assert.equal((await ask({ decisions, respond })).res.reason, 'timeout')
})

test('nothing is sent without a key, or with a credential or too much text', async () => {
  const cases = [['no_key', { key: '' }], ['credential_in_input', { input: { log: `token\nsk-${'a1'.repeat(15)}` } }], ['credential_in_input', { input: { password: 'hunterhunter' } }], ['input_too_large', { input: { log: 'x'.repeat(4001) } }]]
  for (const [reason, more] of cases) {
    const { res, calls, log } = await ask(more)
    assert.deepEqual([res.reason, res.answer, res.costUsd, calls.length], [reason, 'none_of_these', 0, 0])
    assert.deepEqual(readEvents(log).map((e) => e.type), ['decision_answered'])
  }
})

test('the limit is reserved before the call, holds across calls at once and resets the next day', async () => {
  const log = newLog(), now = () => Date.parse('2026-12-24T12:00:00Z')
  const probe = await ask({ now })
  const one = readEvents(probe.log)[0].reservedUsd
  const decisions = { ...loadDecisions(file), dailyLimitUsd: one * 1.5 }
  let reservedFirst = false
  // With cache writes the cost is unknown, so the whole reservation stays spent.
  const respond = () => { reservedFirst = readEvents(log).some((e) => e.type === 'decision_reserved'); return reply('timeout', 0.9, { usage: usage(1000, 0, 5) }) }
  const both = await Promise.all([ask({ decisions, log, now, respond }), ask({ decisions, log, now, respond })])
  assert.ok(reservedFirst)
  assert.deepEqual(both.map((x) => x.res.reason), [null, 'daily_limit'])
  assert.equal(both[0].res.costUsd, null)
  assert.equal(both[1].calls.length, 0)
  assert.equal(spentToday(readEvents(log), now()), one)
  const next = await ask({ decisions, log, now: () => now() + 86_400_000 })
  assert.equal(next.res.reason, null)
})

test('a threshold can be set per choice, and a yes/no question needs no choices', async () => {
  const decisions = loadDecisions(file)
  decisions.questions = [{ ...decisions.questions[0], type: 'yes_no', choices: undefined, thresholds: { default: 0.5, yes: 0.95 }, fallback: { by: 'person', answer: 'hold' } }]
  checkDecisions(decisions)
  const predicate = (probability, more) => () => answered({ name: 'failure-cause', type: 'predicate', probability, ...more })
  const yes = await ask({ decisions, respond: predicate(0.9) })
  assert.deepEqual([yes.res.by, yes.res.answer, yes.res.reason], ['person', 'hold', 'unsure'])
  const sent = JSON.parse(yes.calls[0].init.body).questions[0]
  assert.deepEqual([Object.keys(sent), sent.type], [['name', 'type', 'instructions'], 'predicate'])
  const no = await ask({ decisions, respond: predicate(0.1) })
  assert.deepEqual([no.res.by, no.res.answer, no.res.confidence], ['model', 'no', 0.9])
  for (const respond of [predicate(2), predicate(0.9, { value: true }), predicate(0.9, { confidence: 0.9 })]) {
    assert.equal((await ask({ decisions, respond })).res.reason, 'answer_unreadable')
  }
})

test('a wrong question is refused', () => {
  const good = loadDecisions(file), q = good.questions[0]
  for (const change of [{ version: 0 }, { choices: [q.choices[0]] }, { choices: ['one', 'two'] }, { choices: q.choices.map(({ value }) => ({ value })) },{ instructions: '' }, { thresholds: { default: 2 } }, { fallback: { by: 'rule', answer: 'maybe' } }, { timeoutMs: undefined }]) {
    assert.throws(() => checkDecisions({ ...good, questions: [{ ...q, ...change }] }), /Decisions file refused/, JSON.stringify(change))
  }
  assert.throws(() => checkDecisions({ ...good, dailyLimitUsd: undefined }), /dailyLimitUsd/)
})

test('the command answers by rule without a key and by a fake provider with one, printing neither input nor key', () => {
  const run = (args, env = {}, pre = []) => spawnSync(process.execPath, [...pre, CLI, 'decide', ...args], { encoding: 'utf8', env: { ...process.env, OPENAI_API_KEY: '', HOME: root, USERPROFILE: root, ...env } })
  const without = run(['failure-cause', JSON.stringify(INPUT)])
  assert.equal(without.status, 0, without.stderr)
  assert.equal(JSON.parse(without.stdout).reason, 'no_key')
  assert.equal(readEvents(join(root, '.turnmesh', 'decisions', 'events.jsonl')).length, 1)

  const fake = `globalThis.fetch = async () => new Response(${JSON.stringify(JSON.stringify({ model: 'gpt-6-luna', answers: [choice('permission', 1)], usage: usage() }))})`
  const withKey = run(['failure-cause', JSON.stringify(INPUT),'--log', newLog()], { OPENAI_API_KEY: KEY }, ['--import', `data:text/javascript,${encodeURIComponent(fake)}`])
  assert.equal(withKey.status, 0, withKey.stderr)
  assert.equal(JSON.parse(withKey.stdout).answer, 'permission')
  for (const secret of ['ZEBRA', KEY]) assert.ok(!(withKey.stdout + withKey.stderr).includes(secret))

  for (const args of [[], ['failure-cause'], ['failure-cause', 'ZEBRA'], ['no-such-question', '{"a":1}']]) {
    const res = run(args)
    assert.equal(res.status, 1, args.join(' '))
    assert.ok(!res.stderr.includes('ZEBRA'))
  }
})
