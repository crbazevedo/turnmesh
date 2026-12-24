import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assessSilence, buildBrief, projectHandoff, silenceStep } from '../src/handoff.mjs'
import { readEvents } from '../src/events.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const MIN = 60000
const now = 1_000 * MIN
const iso = (ms) => new Date(ms).toISOString()
const ask = (minAgo, over = {}) => assessSilence({ harness: 'a', seenAt: [now - minAgo * MIN], now, ...over }).status

test('silence is judged against the limit, and never guessed', () => {
  assert.deepEqual([ask(20), ask(21), ask(6, { limitMs: 5 * MIN })], ['alive', 'silent', 'silent'])
  assert.equal(ask(0, { seenAt: [] }), 'unknown')
})

test('a long task is not silence, but the protection ends', () => {
  const tasks = (minAgo, harness = 'a') => [{ status: 'em_curso', harness, startedAt: iso(now - minAgo * MIN) }]
  assert.equal(ask(50, { tasks: tasks(50) }), 'busy')
  assert.equal(ask(61, { tasks: tasks(61) }), 'silent')
  assert.equal(ask(50, { tasks: tasks(50, 'b') }), 'silent')
  assert.equal(ask(50, { busyUntil: now - 10 * MIN }), 'busy')
  assert.equal(ask(90, { busyUntil: now + 500 * MIN }), 'silent')
})

const c = (harness) => ({ harness, enabled: true, available: true, start: 'manual' })
const silent = { status: 'silent', since: now - 30 * MIN }
const step = (over) => silenceStep({ silence: silent, from: 'a', candidates: [c('a'), c('b'), c('c')], now, ...over })
const waiting = (minAgo) => ({ status: 'waiting', reason: 'coordinator_silent', to: 'b', startedAt: iso(now - minAgo * MIN), steps: [] })

test('a silent coordinator is replaced once, and a waiting offer expires', () => {
  assert.equal(step().to, 'b')
  assert.equal(step({ handoff: waiting(5) }).to, undefined)
  assert.deepEqual(step({ handoff: waiting(61) }), { withdraw: 'not_accepted', to: 'c', start: 'manual' })
  assert.equal(step({ silence: { status: 'alive' }, handoff: waiting(5) }).withdraw, 'coordinator_back')
  assert.equal(step({ candidates: [c('a')] }).to, null)
  const events = [{ type: 'handoff_started', at: iso(now - MIN), silent: { harness: 'b' } }]
  assert.equal(step({ events }).to, 'c', 'one that just went silent is not picked')
})

test('another open handoff expires too, and a rehearsal is ignored', () => {
  const other = (minAgo) => ({ ...waiting(minAgo), reason: 'quota' })
  assert.equal(step({ handoff: other(5) }).to, undefined)
  assert.deepEqual(step({ handoff: other(61) }), { withdraw: 'not_accepted', to: 'c', start: 'manual' })
  assert.equal(step({ silence: { status: 'alive' }, handoff: other(5) }).withdraw, null)
  for (const status of ['waiting', 'running']) {
    assert.deepEqual(step({ handoff: { ...waiting(5), status, rehearsal: true } }), { withdraw: null, to: 'b', start: 'manual' })
  }
})

const two = [c('b'), c('c')]
const tried = (minAgo, error, over = {}) => [
  { type: 'handoff_started', id: 'H', to: 'b', at: iso(now - (minAgo + 1) * MIN), ...over },
  { type: 'handoff_failed', id: 'H', error, at: iso(now - minAgo * MIN) }
]

test('a successor that failed lately is passed over, for a while', () => {
  const to = (events) => step({ candidates: two, events }).to
  assert.equal(to(tried(5, 'no session')), 'c')
  assert.equal(to(tried(5, 'Withdrawn: not_accepted')), 'c')
  assert.equal(to(tried(5, 'Withdrawn: coordinator_back')), 'b')
  assert.equal(to(tried(5, 'no session', { rehearsal: true })), 'b')
  assert.equal(to(tried(61, 'no session')), 'b')
  const both = [...tried(5, 'no session'), ...tried(4, 'no session', { id: 'I', to: 'c' }).map((e) => ({ ...e, id: 'I' }))]
  assert.equal(to(both), null)
})

test('a stalled handoff is withdrawn before the next one starts', () => {
  const running = (minAgo) => ({ ...waiting(30), status: 'running', steps: [{ at: iso(now - minAgo * MIN) }] })
  assert.equal(step({ candidates: two, handoff: running(5) }).to, undefined)
  assert.deepEqual(step({ candidates: two, handoff: running(16) }), { withdraw: 'stalled', to: 'c', start: 'manual' })
  assert.deepEqual(step({ candidates: [c('b')], handoff: running(16) }), { withdraw: 'stalled', to: null, start: null })
  assert.equal(step({ candidates: two, events: tried(5, 'Withdrawn: stalled') }).to, 'c')
})

test('the brief tells the successor to restart the outer loops', () => {
  assert.match(buildBrief({ id: 'H', from: 'a', to: 'b', expected: {} }), /turn the outer loops back on/)
})

test('the CLI records the heartbeat, then the silence and the handoff', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-silent-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'pointers.json'), JSON.stringify({ items: [] }))
  const lease = { current: 'a', token: 'HO-secret' }
  writeFileSync(join(dir, 'last-availability.json'), JSON.stringify({ harnesses: { a: {}, b: {} }, coordinator: lease }))
  const cli = (args, token = 'HO-secret') => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, TM_LEASE: token } })
  const watch = () => JSON.parse(cli(['handoff-watch', dir]).stdout)

  assert.equal(watch().status, 'unknown')
  assert.equal(cli(['heartbeat', dir], 'old').status, 3)
  assert.equal(cli(['coordinate', dir, 'status']).status, 0)
  assert.equal(watch().status, 'alive')

  const file = join(dir, 'coordinator-alive.json')
  const beat = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(JSON.stringify(beat).includes('HO-secret'), false)
  writeFileSync(file, JSON.stringify({ ...beat, at: beat.at - 25 * MIN }))
  const out = watch()
  assert.deepEqual([out.status, out.to], ['silent', 'b'])
  const h = projectHandoff(readEvents(join(dir, 'events.jsonl')))
  assert.deepEqual([h.status, h.silent], ['waiting', { harness: 'a', since: iso(beat.at - 25 * MIN) }])
  assert.equal(watch().to, null, 'no second offer while one waits')
  const rehearsal = { type: 'handoff_started', id: 'R', from: 'a', to: 'b', rehearsal: true, seq: 999, at: new Date().toISOString() }
  appendFileSync(join(dir, 'events.jsonl'), `${JSON.stringify(rehearsal)}\n`)

  assert.equal(cli(['heartbeat', dir]).status, 0)
  assert.equal(watch().withdrawn, 'coordinator_back')
})

test('a takeover that has started but recorded no step yet is left alone', () => {
  const started = { ...waiting(1), status: 'running', steps: [] }
  const r = step({ candidates: [c('b'), c('c')], handoff: started })
  assert.equal(r.withdraw ?? null, null)
  assert.equal(r.to ?? null, null)
})
