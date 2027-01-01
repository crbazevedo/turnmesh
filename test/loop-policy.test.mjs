import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readEvents } from '../src/events.mjs'
import { checkReviewConfig, commitReview, externalReviewCommand, reviewOnGitHub } from '../src/external-review.mjs'
import { evaluateLoopPolicy } from '../src/loop-policy.mjs'

const NOW = Date.parse('2026-12-23T21:45:00.000Z')
const RECENT_RETRO = '2026-12-23T21:30:00.000Z'

test('evaluateLoopPolicy enforces strict deterministic priority order', () => {
  assert.equal(evaluateLoopPolicy({ panelOk: false, triageIssues: 2, now: NOW }).action, 'restart_panel')
  assert.equal(evaluateLoopPolicy({ panelOk: true, failedCi: ['turnmesh'], triageIssues: 1, now: NOW }).action, 'fix_ci')
  assert.equal(evaluateLoopPolicy({ panelOk: true, triageIssues: 1, now: NOW }).action, 'run_triage')
})

test('evaluateLoopPolicy detects stale active tasks before monitoring', () => {
  const res = evaluateLoopPolicy({
    panelOk: true,
    activeTasks: [{ id: 'stuck-1', started_at: '2026-12-23T21:20:00.000Z' }],
    lastRetroAt: RECENT_RETRO,
    now: NOW,
    staleTaskMs: 10 * 60 * 1000
  })
  assert.equal(res.action, 'diagnose_stale')
  assert.deepEqual(res.taskIds, ['stuck-1'])
})

test('evaluateLoopPolicy runs retro when due, else dispatches, waits gate, or triggers proactive', () => {
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, lastRetroAt: '2026-12-23T20:00:00.000Z', now: NOW }).action,
    'run_retro'
  )
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, readyTasks: [{ id: 'r1' }], lastRetroAt: RECENT_RETRO, now: NOW }).action,
    'dispatch_ready'
  )
  const gateRes = evaluateLoopPolicy({ panelOk: true, pendingGates: 1, lastRetroAt: RECENT_RETRO, now: NOW })
  assert.equal(gateRes.action, 'trigger_proactive')
  assert.equal(gateRes.pendingGates, 1)
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, pendingGates: 1, allowProactive: false, lastRetroAt: RECENT_RETRO, now: NOW }).action,
    'await_gate'
  )
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, lastRetroAt: RECENT_RETRO, now: NOW }).action,
    'trigger_proactive'
  )
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, lastRetroAt: 'not-a-date', now: NOW }).action,
    'run_retro'
  )
  assert.equal(
    evaluateLoopPolicy({ panelOk: true, activeTasks: [{ id: 'no-ts' }], lastRetroAt: RECENT_RETRO, now: NOW }).action,
    'diagnose_stale'
  )
})

const contract = (path, files = 2) => ({ doneCriteria: [{ id: 'C1', text: 'works' }], writeScope: [path], size: { files, lines: 50 } })
const policy = (over) => evaluateLoopPolicy({ lastRetroAt: RECENT_RETRO, now: NOW, ...over })
const running = (c) => [{ id: 'run', started_at: '2026-12-23T21:44:00.000Z', contract: c }]

test('contracts hold back unclear or oversized work and let the next task through', () => {
  const big = { id: 'big', contract: contract('src/a.mjs', 99) }
  const res = policy({ readyTasks: [big, { id: 'ok', contract: contract('src/b.mjs') }] })
  assert.deepEqual([res.action, res.taskId, res.held.map((h) => [h.taskId, h.action])], ['dispatch_ready', 'ok', [['big', 'split']]])
  assert.deepEqual(policy({ readyTasks: [big] }).reason, 'task_too_big')
  const bare = policy({ readyTasks: [{ id: 'bare' }], requireContracts: true })
  assert.deepEqual([bare.action, bare.reason, bare.taskId], ['prepare_task', 'contract_incomplete', 'bare'])
  assert.equal(policy({ readyTasks: [{ id: 'x', contract: null }] }).action, 'prepare_task')
  assert.equal(policy({ readyTasks: [{ id: 'bare' }] }).action, 'dispatch_ready', 'contracts stay optional')
})

test('a second task starts beside a running one only with a free slot and a separate scope', () => {
  const ready = [{ id: 'clash', contract: contract('src/run.mjs') }, { id: 'free', contract: contract('docs/') }]
  const res = policy({ activeTasks: running(contract('src/run.mjs')), readyTasks: ready, maxActive: 2 })
  assert.deepEqual([res.action, res.reason, res.taskId, res.held[0].action], ['dispatch_ready', 'parallel_scope_free', 'free', 'wait'])
  for (const over of [
    { maxActive: 1 }, {}, { maxActive: 2, readyTasks: [ready[0]] },
    { maxActive: 2, activeTasks: running(undefined) }, // unknown scope: overlap can't be ruled out
    { maxActive: 2, readyTasks: [{ id: 'bare' }] }
  ]) assert.equal(policy({ activeTasks: running(contract('src/run.mjs')), readyTasks: ready, ...over }).action, 'monitor_active', JSON.stringify(over))
})

test('only proven findings ask for a fix; unchecked or unreadable reviews ask for a check', () => {
  const finding = (id) => ({ id, claim: 'breaks', repro: { code: 'x' } })
  const ran = (failed) => ({ ran: true, failed })
  const fix = policy({ reviews: [{ taskId: 'A', findings: [finding('F1'), finding('F2')], results: { F1: ran(true) } }], activeTasks: running() })
  assert.deepEqual([fix.action, fix.reviews], ['fix_findings', [{ taskId: 'A', findings: ['F1'] }]])
  assert.equal(policy({ reviews: [{ taskId: 'A', findings: [finding('F1')] }] }).action, 'verify_findings')
  for (const bad of [null, { taskId: 'A' }, { taskId: 'A', findings: [{}] }]) assert.equal(policy({ reviews: [bad] }).action, 'verify_findings', JSON.stringify(bad))
  assert.equal(policy({ reviews: [{ taskId: 'A', findings: [finding('F1')], results: { F1: ran(false) } }, { taskId: 'B', findings: [] }] }).action, 'trigger_proactive')
})

test('parallel dispatch never repeats a running task or stops at an undeclared one', () => {
  const c = contract('src/run.mjs')
  assert.equal(policy({ maxActive: 2, activeTasks: running(c), readyTasks: [{ id: 'run', contract: c }] }).action, 'monitor_active')
  const other = { maxActive: 2, activeTasks: running(c).map((t) => ({ ...t, project: 'recoturn' })) }
  assert.equal(policy({ ...other, readyTasks: [{ id: 'next', project: 'turnmesh', contract: c }] }).taskId, 'next')
  assert.equal(policy({ ...other, readyTasks: [{ id: 'next', contract: { ...c, project: 'turnmesh' } }] }).taskId, 'next')
  assert.equal(policy({ ...other, readyTasks: [{ id: 'next', contract: c }] }).action, 'monitor_active', 'an unknown project may be the same one')
  assert.equal(policy({ maxActive: 2, activeTasks: running(c), readyTasks: [{ id: 'bare' }, { id: 'free', contract: contract('docs/') }] }).taskId, 'free')
})

test('malformed input holds work instead of crashing or being ignored', () => {
  assert.equal(evaluateLoopPolicy(null).action, 'run_retro')
  assert.equal(policy({ activeTasks: [null] }).action, 'diagnose_stale')
  assert.equal(policy({ readyTasks: [null, { id: 'ok' }] }).taskId, 'ok')
  assert.equal(policy({ reviews: { taskId: 'A' }, readyTasks: [{ id: 'ok' }] }).action, 'verify_findings')
  assert.equal(policy({ limits: { files: '10' }, readyTasks: [{ id: 'a', contract: contract('src/a.mjs') }] }).action, 'prepare_task')
})

test('retroDue decides about the retro when given; otherwise the clock does', () => {
  const old = '2026-12-23T20:00:00.000Z'
  assert.equal(policy({ lastRetroAt: old, retroDue: false }).action, 'trigger_proactive')
  assert.equal(policy({ retroDue: true }).action, 'run_retro')
  assert.equal(policy({ lastRetroAt: old, retroDue: null }).action, 'run_retro', 'unknown falls back to the clock')
})

const PR = { repo: 'o/r', pr: 7, commit: 'abc', authorHarness: 'claude' }
const OUTSIDE = [{ id: 'openrouter', available: true, usedToday: 0, dailyLimit: 40 }, { id: 'github', available: true }]
const BUSY_MAIN = { claude: { capacity: 2 }, grok: { capacity: 1, headroomPct: 10 } }
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString()
const event = (type, minutes, more) => ({ type: `external_review_${type}`, at: ago(minutes), reviewer: 'openrouter', repo: 'o/r', pr: 7, commit: 'abc', ...more })
const ask = (over) => policy({ pullRequests: [PR], externalReviewers: OUTSIDE, harnesses: BUSY_MAIN, ...over })
const sentTo = (over) => (ask(over).requests ?? []).map((r) => r.reviewer)

test('a waiting pull request goes outside only when no independent main reviewer is free', () => {
  const res = ask()
  assert.deepEqual([res.action, res.requests], ['request_external_review', [{ repo: 'o/r', pr: 7, commit: 'abc', reviewer: 'openrouter' }]])
  const one = { grok: { capacity: 1 } }
  assert.deepEqual(sentTo({ harnesses: one }), [], 'a free main reviewer takes it')
  assert.deepEqual(sentTo({ harnesses: one, activeTasks: [{ id: 't', harness: 'grok', started_at: ago(1) }] }), ['openrouter'])
  assert.deepEqual(ask({ harnesses: one, pullRequests: [PR, { ...PR, pr: 8 }] }).requests.map((r) => r.pr), [8], 'one slot takes one')
  for (const over of [{ harnesses: undefined }, { externalReviewers: [] }, { pullRequests: [{ ...PR, commit: undefined }] }, { pullRequests: [{ ...PR, authorHarness: undefined }] }]) assert.deepEqual(sentTo(over), [], JSON.stringify(over))
  const spent = [{ id: 'openrouter', available: true, usedToday: 39, dailyLimit: 40 }]
  assert.equal(ask({ pullRequests: [PR, { ...PR, pr: 8 }], externalReviewers: spent }).requests.length, 1, 'the daily budget holds')
})

test('a commit is sent once, and a new commit again', () => {
  for (const sent of [event('requested', 1), event('completed', 90, { findings: [] }), event('unavailable', 900, { reason: 'private_repo' }), event('requested', 1, { reviewer: 'github' })]) {
    assert.deepEqual(sentTo({ reviewEvents: [sent], externalReviewers: [OUTSIDE[0]] }), [], sent.type)
  }
  assert.deepEqual(sentTo({ reviewEvents: [event('completed', 90, { findings: [], commit: 'old' })] }), ['openrouter'])
})

test('GitHub is looked at again while it has not answered, not on every tick, and not for ever', () => {
  const asked = event('requested', 30, { reviewer: 'github' })
  assert.deepEqual(ask({ reviewEvents: [asked] }).requests, [{ repo: 'o/r', pr: 7, commit: 'abc', reviewer: 'github', collect: true }])
  assert.deepEqual(sentTo({ reviewEvents: [asked, { ...asked, type: 'outside_review_polled', at: ago(2) }] }), [])
  assert.deepEqual(sentTo({ reviewEvents: [event('requested', 1500, { reviewer: 'github' })], externalReviewers: [OUTSIDE[1]] }), [])
})

test('a failed poll leaves the GitHub request outstanding, with no second reviewer', () => {
  const asked = event('requested', 60, { reviewer: 'github' })
  const failed = (minutes) => event('unavailable', minutes, { reviewer: 'github', reason: 'github_error', commit: undefined })
  for (const reviewEvents of [[asked, failed(2)], [asked, { ...asked, type: 'external_review_waiting' }, failed(30), failed(2)]]) {
    assert.equal(commitReview(reviewEvents, PR, 'github', NOW).state, 'running')
    assert.deepEqual(sentTo({ reviewEvents }), [])
  }
  assert.deepEqual(ask({ reviewEvents: [asked, failed(20)] }).requests, [{ repo: 'o/r', pr: 7, commit: 'abc', reviewer: 'github', collect: true }])
  assert.equal(commitReview([event('requested', 1500, { reviewer: 'github' }), failed(2)], PR, 'github', NOW).state, 'gave_up')
})

test('a failed request is not outstanding, unless GitHub shows it or cannot be asked', () => {
  const bot = { login: 'Copilot', type: 'Bot' }
  const attempt = (look) => {
    const log = join(mkdtempSync(join(tmpdir(), 'post-')), 'e.jsonl')
    let posted = false
    const out = reviewOnGitHub({ config: checkReviewConfig({ github: { enabled: true } }), log, repo: 'o/r', pr: 7, now: () => NOW, run: (a) => {
      if (a.includes('POST')) { posted = true; throw new Error('POST') }
      if (a[1].endsWith('/requested_reviewers')) return JSON.stringify({ users: posted ? look() : [] })
      return JSON.stringify(a[1].includes('/reviews') ? [] : { head: { sha: 'abc' } })
    } })
    return { out, events: readEvents(log) }
  }
  const refused = attempt(() => [])
  assert.equal(refused.out.reason, 'request_failed')
  assert.deepEqual(refused.events.map((e) => [e.type, e.reason, e.commit]), [['external_review_requested', undefined, 'abc'], ['external_review_unavailable', 'request_failed', 'abc']])
  assert.equal(commitReview(refused.events, PR, 'github', NOW).state, 'later')
  assert.equal(commitReview(refused.events, PR, 'github', NOW + 16 * 60_000).state, 'due')
  assert.deepEqual(sentTo({ reviewEvents: refused.events }), ['openrouter'])
  const arrived = attempt(() => [bot])
  assert.equal(arrived.out.status, 'waiting')
  const unknown = attempt(() => { throw new Error('look') })
  assert.equal(unknown.out.reason, 'github_error')
  for (const { events } of [arrived, unknown]) {
    assert.equal(commitReview(events, PR, 'github', NOW).state, 'running')
    assert.deepEqual(sentTo({ reviewEvents: events }), [])
  }
})

test('polls alone give up 24 hours after the first one', () => {
  const polled = (minutes) => ({ ...event('requested', minutes, { reviewer: 'github' }), type: 'outside_review_polled' })
  assert.equal(commitReview([polled(60), polled(20)], PR, 'github', NOW).state, 'collect')
  assert.equal(commitReview([polled(1500), polled(20)], PR, 'github', NOW).state, 'gave_up')
})

test('findings enter the queue only after their evidence is checked', () => {
  const findings = [{ id: 'F1', claim: 'breaks', repro: { code: 'x' } }, { id: 'F2', claim: 'maybe', repro: null }]
  const reviewEvents = [event('completed', 5, { findings })]
  const unchecked = ask({ reviewEvents })
  assert.deepEqual([unchecked.action, unchecked.reviews], ['verify_findings', [{ taskId: 'o/r#7', findings: ['F1'] }]])
  const checked = (failed) => ask({ reviewEvents, pullRequests: [{ ...PR, taskId: 'T', results: { F1: { ran: true, failed } } }] })
  assert.deepEqual([checked(true).action, checked(true).reviews], ['fix_findings', [{ taskId: 'T', findings: ['F1'] }]])
  assert.equal(checked(false).action, 'trigger_proactive')
})

test('a busy free model is tried again later, with a longer wait each time', () => {
  const busy = (minutes) => event('unavailable', minutes, { reason: 'no_model_answered', tried: [{ reason: 'rate_limited' }] })
  assert.deepEqual(sentTo({ reviewEvents: [busy(10)] }), [], 'GitHub does not step in while the free model is only busy')
  assert.deepEqual(sentTo({ reviewEvents: [busy(16)] }), ['openrouter'])
  assert.deepEqual(sentTo({ reviewEvents: [busy(60), busy(20)] }), [])
  assert.deepEqual(sentTo({ reviewEvents: [busy(60), busy(31)] }), ['openrouter'])
  assert.deepEqual(sentTo({ reviewEvents: [event('requested', 16)] }), ['openrouter'], 'a request that never ended')
  const spent = [{ id: 'openrouter', available: false, reason: 'daily_limit' }]
  assert.deepEqual(sentTo({ reviewEvents: [busy(60)], externalReviewers: spent }), [])
})

test('a real run records the commit, so the loop knows what was sent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-')), log = join(dir, 'e.jsonl'), configFile = join(dir, 'c.json')
  writeFileSync(configFile, JSON.stringify({ openrouter: { enabled: true, models: ['lab/alpha:free'] } }))
  const run = (args) => args[0] === 'pr' ? 'diff --git a/a.mjs b/a.mjs\n+b\n' : JSON.stringify({ visibility: 'public', head: { sha: 'abc' } })
  const free = { id: 'lab/alpha:free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['structured_outputs'] }
  const fetchFn = async (url) => url.endsWith('/models') ? Response.json({ data: [free] }) : new Response('', { status: 429 })
  await externalReviewCommand({ action: 'openrouter', repo: 'o/r', pr: '7', configFile, log, run, fetchFn, key: 'test-key-not-real' })
  const events = readEvents(log)
  assert.deepEqual(events.map((e) => e.commit), ['abc', 'abc', 'abc'])
  assert.equal(commitReview(events, PR, 'openrouter').state, 'later')
  assert.equal(commitReview(events, PR, 'openrouter', Date.now() + 16 * 60_000).state, 'due')
  const gh = join(dir, 'g.jsonl'), bot = { login: 'Copilot', type: 'Bot' }
  reviewOnGitHub({ config: checkReviewConfig({ github: { enabled: true } }), log: gh, repo: 'o/r', pr: 7, run: (a) => JSON.stringify(a[1].endsWith('/requested_reviewers') ? { users: [bot] } : a[1].includes('/reviews') ? [] : { head: { sha: 'abc' } }) })
  assert.deepEqual(readEvents(gh).map((e) => [e.type, e.commit]), [['outside_review_polled', 'abc']])
})

test('a request that failed for good does not start the clock of the retry', () => {
  const at = (minAgo) => new Date(NOW - minAgo * 60_000).toISOString()
  const e = (type, minAgo, more = {}) => ({ type, reviewer: 'github', repo: PR.repo, pr: PR.pr, commit: PR.commit, at: at(minAgo), ...more })
  const events = [
    e('external_review_requested', 25 * 60), e('external_review_unavailable', 25 * 60, { reason: 'request_failed' }),
    e('external_review_requested', 20), e('external_review_waiting', 20)
  ]
  assert.equal(commitReview(events, PR, 'github', NOW).state, 'collect')
})

test('C1-C3 an existing name on Object does not consume or create review capacity', async () => {
  const { planSlots } = await import('../src/slots.mjs')
  const { deriveDispatchState, planMultiHarnessDispatch } = await import('../src/dispatch-policy.mjs')
  for (const id of ['aux', 'constructor', 'toString', '__proto__']) {
    for (const [capacity, busy, expected] of [[1, 0, [2, 3]], [2, 0, [3]], [1, 1, [1, 2, 3]], [2, 1, [2, 3]]]) {
      const harnesses = { [id]: { enabled: true, roles: ['review'], capacity } }
      const active = [{ id: 'a', startedAt: NOW, status: 'em_curso', harness: id.toUpperCase() }].slice(0, busy)
      const input = { now: NOW, retroDue: false, harnesses, activeTasks: active,
        pullRequests: [1, 2, 3].map(pr => ({ ...PR, pr })) }
      const plan = evaluateLoopPolicy({ ...input, externalReviewers: [{ id: 'github', available: true }] })
      assert.deepEqual(plan.requests?.map(r => r.pr) ?? [], expected, id)
      assert.equal(evaluateLoopPolicy(input).requests, undefined)
      assert.equal(planSlots({ harnesses, active }).free, capacity - busy)
      const pointer = deriveDispatchState({ items: active }, { fleet: harnesses, now: NOW })
      assert.deepEqual(pointer.initialLoad, busy ? { [id]: 1 } : {})
      const result = planMultiHarnessDispatch([{ id: 'r', kind: 'review' }], { fleet: harnesses, ...pointer })
      assert.deepEqual(result.finalLoad, { [id]: Math.min(capacity, busy + 1) })
      assert.deepEqual(result.finalLoad, JSON.parse(JSON.stringify(result.finalLoad)))
    }
  }
})
