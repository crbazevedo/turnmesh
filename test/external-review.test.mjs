import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planMultiHarnessDispatch } from '../src/dispatch-policy.mjs'
import { appendEvent, readEvents } from '../src/events.mjs'
import { scanCredentials } from '../src/secret-scan.mjs'
import { changedFiles, checkReviewConfig, externalReviewCommand, externalReviewSummary, loadReviewConfig, readKey, reviewOnGitHub, reviewWithOpenRouter, reviewersNow } from '../src/external-review.mjs'

/** An invented address with a password, put together here so that secret scanners do not read it as a real one. */
const fakeAddress = (scheme, user, host) => [scheme, '://', user, ':', ['not', 'a', 'password'].join('-'), '@', host].join('')
const A = 'lab/alpha:free', B = 'lab/beta:free', KEY = 'test-key-not-real'
const DIFF = 'diff --git a/src/a.mjs b/src/a.mjs\n--- a/src/a.mjs\n+++ b/src/a.mjs\n@@ -1 +1 @@\n-a\n+b\n'
const config = (more = {}) => checkReviewConfig({ openrouter: { enabled: true, models: [A, B], ...more } })
const newLog = () => join(mkdtempSync(join(tmpdir(), 'ext-')), 'events.jsonl')
const model = (id, more = {}) => ({ id, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['structured_outputs'], ...more })
const finding = { id: 'F1', file: 'src/a.mjs', line: 1, severity: 'P1', claim: 'b is undefined', evidence: '+b', suggestion: 'define it', reproCode: null }
const answer = (m, findings = [finding], more = {}) => ({ model: m, usage: { prompt_tokens: 9, completion_tokens: 3, cost: 0 }, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ findings }) } }], ...more })

/** A stand-in for OpenRouter that keeps what it was sent. */
function server(replies, catalog = [model(A), model(B)]) {
  const sent = []
  const fetchFn = async (url, init) => {
    if (url.endsWith('/models')) return Response.json({ data: catalog })
    sent.push({ headers: init.headers, body: JSON.parse(init.body) })
    const r = replies.shift()
    if (r instanceof Error) throw r
    return typeof r === 'number' ? new Response(`echo ${KEY}`, { status: r }) : Response.json(r)
  }
  return { fetchFn, sent }
}
const review = (s, more = {}) => reviewWithOpenRouter({ config: config(), key: KEY, log: newLog(), repo: 'o/r', pr: 1, visibility: 'PUBLIC', diff: DIFF, fetchFn: s.fetchFn, ...more })

test('a paid model, a key in the config or a budget at the ceiling is refused', () => {
  for (const bad of [{ models: ['lab/alpha'] }, { models: ['~lab/latest:free'] }, { models: [] }, { apiKey: 'x' }, { dailyLimit: 50 }, { perMinute: 20 }]) assert.throws(() => config(bad), /refused/)
  assert.throws(() => config({ models: ['lab/alpha'] }), /ends in ":free"/)
})

test('without a config both reviewers are off, and nothing is sent or logged', async () => {
  const off = loadReviewConfig('no-such-file.json'), s = server([]), log = newLog()
  assert.deepEqual(reviewersNow({ config: off, hasKey: true }).map((r) => r.reason), ['disabled', 'disabled'])
  assert.equal((await review(s, { config: off, log })).reason, 'disabled')
  assert.equal((await review(s, { key: null, log })).reason, 'no_key')
  assert.equal(reviewOnGitHub({ config: off, log, repo: 'o/r', pr: 1, run: () => assert.fail('called') }).reason, 'disabled')
  assert.equal(s.sent.length, 0)
  assert.deepEqual(readEvents(log), [])
})

test('a review denies data collection, sends only changed files and logs the model, tokens and cost', async () => {
  const s = server([answer(A, [finding, { ...finding, id: 'F2', file: 'src/other.mjs' }])]), log = newLog()
  const out = await review(s, { log, files: { 'src/a.mjs': 'b', 'src/other.mjs': 'NOT CHANGED' } })
  assert.equal(out.status, 'completed')
  assert.deepEqual(out.findings.map((f) => f.id), ['F1'])
  assert.equal(out.dropped, 1)
  assert.equal(out.triage.fix.length, 0, 'an unproven finding never becomes a fix')
  const { body } = s.sent[0]
  assert.deepEqual(body.provider, { data_collection: 'deny', require_parameters: true })
  assert.equal(body.models, undefined)
  assert.ok(!JSON.stringify(body).includes('NOT CHANGED'))
  const done = readEvents(log).at(-1)
  assert.deepEqual([done.type, done.model, done.inputTokens, done.outputTokens, done.costUsd, done.findings.length], ['external_review_completed', A, 9, 3, 0, 1])
  assert.ok(!readFileSync(log, 'utf8').includes(KEY))
})

test('a credential in the diff or in a changed file blocks the call, and its value is not logged', async () => {
  const secret = 'ghp_' + 'a1'.repeat(15)
  for (const more of [{ diff: DIFF + `+const k = "${secret}"\n` }, { files: { 'src/a.mjs': secret } }, { diff: DIFF + '+-----BEGIN ' + 'PRIVATE KEY-----\n' }]) {
    const s = server([answer(A)]), log = newLog(), out = await review(s, { log, ...more })
    assert.equal(out.reason, 'credential_in_diff')
    assert.ok(out.blocked[0].line > 0)
    assert.equal(s.sent.length, 0)
    assert.ok(!readFileSync(log, 'utf8').includes(secret))
  }
})

test('a private or unknown repository needs its own permission', async () => {
  for (const visibility of ['PRIVATE', undefined]) assert.equal((await review(server([]), { visibility })).reason, 'private_repo')
  assert.equal((await review(server([answer(A)]), { visibility: 'PRIVATE', config: config({ allowPrivateRepos: ['o/r'] }) })).status, 'completed')
})

test('a failure falls back only along the list, and the key never reaches the log', async () => {
  const s = server([500, answer(B)]), log = newLog(), out = await review(s, { log })
  assert.equal(out.model, B)
  assert.deepEqual(s.sent.map((x) => x.body.model), [A, B])
  const down = await review(server([429, new TypeError('no network')]), { log })
  assert.deepEqual([down.status, down.reason], ['unavailable', 'no_model_answered'])
  assert.deepEqual(down.tried.map((t) => t.reason), ['rate_limited', 'network'])
  assert.ok(!readFileSync(log, 'utf8').includes(KEY))
})

test('an answer from a paid model, or with a cost, is thrown away and nothing else is tried', async () => {
  for (const bad of [answer('lab/alpha'), answer(A, [], { usage: { cost: 0.01 } })]) {
    const s = server([bad, answer(B)])
    assert.equal((await review(s)).reason, 'answer_not_free')
    assert.equal(s.sent.length, 1)
  }
})

test('a model that left the free tier, has a price or lacks structured output is skipped with a reason', async () => {
  const s = server([], [model(B, { pricing: { prompt: '0.1', completion: '0' } })])
  assert.deepEqual((await review(s)).tried.map((t) => t.reason), ['left_free_tier', 'not_free'])
  assert.equal((await review(server([], [model(A, { supported_parameters: [] })]))).tried[0].reason, 'no_structured_output')
  assert.equal(s.sent.length, 0)
})

test('a cut or unreadable answer is a failure, not an approval', async () => {
  const cut = answer(A, []); cut.choices[0].finish_reason = 'length'
  const odd = answer(B); odd.choices[0].message.content = 'Looks good!'
  assert.deepEqual((await review(server([cut, odd]))).tried.map((t) => t.reason), ['answer_cut', 'answer_unreadable'])
})

test('the budget counts every request, failed ones too, and stops before the limit is passed', async () => {
  const log = newLog(), one = config({ dailyLimit: 1 })
  await review(server([500, answer(B)]), { log, config: one })
  const s = server([answer(A)])
  assert.equal((await review(s, { log, config: one })).reason, 'daily_limit')
  assert.equal(s.sent.length, 0)
  assert.equal(reviewersNow({ config: one, events: readEvents(log), hasKey: true })[0].reason, 'daily_limit')
  const fast = config({ perMinute: 1 })
  assert.equal((await review(server([500, answer(B)]), { config: fast })).reason, 'minute_limit')
})

test('the key file must be private', { skip: process.platform === 'win32' }, () => {
  const file = join(mkdtempSync(join(tmpdir(), 'key-')), '.env.local')
  writeFileSync(file, `OTHER=1\nOPENROUTER_API_KEY=${KEY}\n`, { mode: 0o600 })
  assert.equal(readKey({ env: {}, file }), KEY)
  chmodSync(file, 0o644)
  assert.throws(() => readKey({ env: {}, file }), (e) => /chmod 600/.test(e.message) && !e.message.includes(KEY))
})

test('GitHub: a request that registers nobody is unavailable, and a ready review is collected once', () => {
  const log = newLog(), g = checkReviewConfig({ github: { enabled: true } })
  let users = [], reviews = []
  const run = (args) => {
    const path = args[1]
    if (args.includes('POST')) return '{}'
    if (path.endsWith('/requested_reviewers')) return JSON.stringify({ users })
    if (path.includes('/comments')) return JSON.stringify([{ id: 7, body: 'b is undefined', path: 'src/a.mjs', line: 1 }])
    if (path.includes('/reviews')) return JSON.stringify(reviews)
    return JSON.stringify({ head: { sha: 'abc' } })
  }
  const go = () => reviewOnGitHub({ config: g, log, repo: 'o/r', pr: 1, run })
  assert.equal(go().reason, 'not_registered')
  assert.equal(reviewersNow({ config: g, events: readEvents(log) })[1].available, false)
  users = [{ login: 'Copilot', type: 'Bot' }]
  assert.equal(go().status, 'waiting')
  reviews = [{ id: 3, commit_id: 'old', user: { login: 'copilot-pull-request-reviewer[bot]', type: 'Bot' } }]
  assert.equal(go().status, 'waiting', 'a review of an older commit does not count')
  reviews[0].commit_id = 'abc'
  assert.equal(go().findings[0].claim, 'b is undefined')
  assert.equal(go().status, 'completed')
  const done = readEvents(log).filter((e) => e.type === 'external_review_completed')
  assert.equal(done.length, 1)
  assert.equal(done[0].costUsd, null)
})

test('the planner sends a review outside only when no independent main reviewer has quota to spare', () => {
  const task = { id: 'r', kind: 'review', authorHarness: 'claude' }
  const fleet = (headroomPct) => ({ claude: { enabled: true, roles: ['review'], capacity: 2 }, grok: { enabled: true, roles: ['review'], capacity: 1, headroomPct } })
  const pick = (f, available = true, t = task) => planMultiHarnessDispatch([t], { fleet: f, externalReviewers: [{ id: 'openrouter', available, model: A }] }).assignments[0]
  assert.equal(pick(fleet(10)).harness, 'openrouter')
  assert.equal(pick(fleet(80)).harness, 'grok')
  assert.equal(pick(fleet(undefined)).harness, 'grok')
  assert.equal(pick(fleet(10), false).harness, 'grok')
  const code = { id: 'c', kind: 'code', authorHarness: 'claude' }
  assert.equal(pick(fleet(10), true, code), undefined, 'both main participants are review-only')
  const local = pick({ worker: { enabled: true, capacity: 1, roles: ['code'] } }, true, code)
  assert.equal(local.harness, 'worker')
  assert.equal(local.external, undefined)
})

test('the summary shows what runs now and leaves an unknown cost unknown', () => {
  const now = Date.now(), at = (ms) => new Date(now - ms).toISOString()
  const e = (type, ms, more) => ({ type: `external_review_${type}`, at: at(ms), reviewer: 'github', repo: 'o/r', pr: 1, ...more })
  const [or, gh] = externalReviewSummary([e('requested', 100), e('waiting', 90)], now)
  assert.equal(or.everUsed, false)
  assert.equal(gh.active.length, 1)
  assert.equal(externalReviewSummary([e('requested', 100), e('completed', 5, { findings: [finding], costUsd: null })], now)[1].costUsd, null)
  assert.equal(externalReviewSummary([e('waiting', 5_000_000)], now)[1].active.length, 0)
})

test('the command refuses a wrong call and reports a GitHub failure without throwing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmd-')), configFile = join(dir, 'c.json'), log = join(dir, 'e.jsonl')
  writeFileSync(configFile, JSON.stringify({ openrouter: { enabled: true, models: [A] } }))
  await assert.rejects(externalReviewCommand({ action: 'openrouter', configFile, log, key: KEY }), /--repo/)
  const out = await externalReviewCommand({ action: 'openrouter', repo: 'o/r', pr: '1', configFile, log, key: KEY, run: () => { throw new Error('gh') } })
  assert.equal(out.reason, 'github_error')
  appendEvent(log, { type: 'task_added', task: { id: 'x' } })
  assert.equal((await externalReviewCommand({ action: 'status', configFile, log, key: null })).reviewers[0].reason, 'no_key')
})

test('GitHub: a look-alike account or an empty review is not a clean review', () => {
  const g = checkReviewConfig({ github: { enabled: true } })
  const go = (review, comments = []) => reviewOnGitHub({ config: g, log: newLog(), repo: 'o/r', pr: 1, run: (args) => {
    if (args.includes('POST')) return '{}'
    if (args[1].endsWith('/requested_reviewers')) return JSON.stringify({ users: [] })
    if (args[1].includes('/comments')) return JSON.stringify(comments)
    return JSON.stringify(args[1].includes('/reviews') ? [{ id: 1, commit_id: 'abc', ...review }] : { head: { sha: 'abc' } })
  } })
  const bot = { login: 'copilot-pull-request-reviewer[bot]', type: 'Bot' }
  assert.equal(go({ user: { login: 'copilot-fan', type: 'User' }, state: 'APPROVED' }).status, 'unavailable')
  assert.equal(go({ user: bot, state: 'COMMENTED', body: 'Copilot was unable to review this pull request.' }).reason, 'no_review_text')
  assert.equal(go({ user: bot, state: 'COMMENTED', body: '## Pull request overview\nReviewed 2 out of 2 changed files.' }).status, 'completed')
  assert.equal(go({ user: bot, state: 'CHANGES_REQUESTED', body: 'Broken' }).findings[0].claim, 'Broken')
})

test('findings that point nowhere, an upstream error and common secrets are not treated as fine', async () => {
  assert.equal((await review(server([answer(A, [{ ...finding, file: 'x.mjs' }]), 500]))).tried[0].reason, 'findings_unusable')
  assert.equal((await review(server([answer(A, [{ ...finding, file: 'b/src/a.mjs' }])]))).findings.length, 1)
  assert.equal((await review(server([{ error: { code: 502 } }, answer(B)]))).model, B)
  for (const line of ['STRIPE_SECRET_KEY=sk_live_' + 'a1'.repeat(10), 'DB_PASSWORD=' + 'p4ss'.repeat(5), 'aws_secret_access_key = "' + 'Ab1/'.repeat(8) + '"']) {
    assert.equal((await review(server([]), { diff: DIFF + `+${line}\n` })).reason, 'credential_in_diff', line.slice(0, 12))
  }
})

test('the planner stops at the daily budget', () => {
  const tasks = ['a', 'b', 'c'].map((id) => ({ id, kind: 'review', authorHarness: 'claude' }))
  const plan = planMultiHarnessDispatch(tasks, { fleet: { claude: { enabled: true, roles: ['review'], capacity: 2 } }, externalReviewers: [{ id: 'openrouter', available: true, usedToday: 39, dailyLimit: 40 }] })
  assert.equal(plan.assignments.filter((a) => a.harness === 'openrouter').length, 1)
})

test('an overview that mentions a failure is still a review, one that read nothing is not, and it can be asked again', () => {
  const g = checkReviewConfig({ github: { enabled: true } }), log = newLog()
  const bot = { login: 'copilot-pull-request-reviewer[bot]', type: 'Bot' }
  let body = '## Pull request overview\nCopilot reviewed 0 out of 3 changed files.', posted = 0
  const go = () => reviewOnGitHub({ config: g, log, repo: 'o/r', pr: 1, run: (args) => {
    if (args.includes('POST')) { posted += 1; return '{}' }
    if (args[1].endsWith('/requested_reviewers')) return JSON.stringify({ users: posted ? [bot] : [] })
    if (args[1].includes('/comments')) return '[]'
    return JSON.stringify(args[1].includes('/reviews') ? [{ id: 1, commit_id: 'abc', user: bot, state: 'COMMENTED', body }] : { head: { sha: 'abc' } })
  } })
  assert.equal(go().reason, 'no_review_text')
  assert.equal(go().status, 'waiting')
  body = '## Pull request overview\nHandles uploads that failed to finish.'
  assert.equal(reviewOnGitHub({ config: g, log: newLog(), repo: 'o/r', pr: 1, run: (a) => a[1].includes('/comments') ? '[]' : JSON.stringify(a[1].includes('/reviews') ? [{ id: 2, commit_id: 'abc', user: bot, state: 'COMMENTED', body }] : { head: { sha: 'abc' } }) }).status, 'completed')
})

test('passwords in addresses are stopped, renamed quoted files are read, and the status reports a spent GitHub budget', async () => {
  assert.equal((await review(server([]), { diff: DIFF + `+DATABASE_URL=${fakeAddress('postgres', 'app', 'db.host')}\n` })).reason, 'credential_in_diff')
  assert.deepEqual(changedFiles('diff --git a/plain.txt "b/caf\\303\\251.txt"\n'), ['caf\u00e9.txt'])
  const log = newLog(), g = checkReviewConfig({ github: { enabled: true, dailyLimit: 1 } })
  appendEvent(log, { type: 'external_review_requested', reviewer: 'github', repo: 'o/r', pr: 1 })
  assert.equal(reviewersNow({ config: g, events: readEvents(log) })[1].reason, 'daily_limit')
  assert.throws(() => config({ timeoutMs: 420_000 }), /300000/)
})

test('passwords without digits or a user name are stopped, and form labels are not', () => {
  const P = 'PASS' + 'WORD'
  for (const line of [`+REDIS_URL=${fakeAddress('redis', '', 'cache.host')}`, `+DB_${P}=correcthorsebattery`, `  POSTGRES_${P}: correcthorsebattery`, `password: 'Pa$$wordLong'`]) assert.ok(scanCredentials(line).length, line.slice(0, 14))
  for (const line of ["password: 'Password'", "password: 'required'", 'DB_PASSWORD=${DB_PASSWORD}', 'const password = readPassword()', 'DB_PASSWORD=process.env.DB']) assert.deepEqual(scanCredentials(line), [], line)
})

test('references, lowercase code and placeholders are not passwords', () => {
  const P = 'PASS' + 'WORD', p = 'pass' + 'word'
  for (const line of [`PG${P}="$DB_${P}"`, `${p}: "{{db_${p}}}"`, `${P}="$(get_${p})"`, `  ${p}: hashedPassword`, `  ${p}: undefined`, `${p} = req.body.${p}`, `DB_${P}=changeme`, `${p}: 'Passwort'`, `${p}: '••••••••••'`]) assert.deepEqual(scanCredentials(line), [], line)
})

test('a compose list entry is stopped, and a path to a secret file is not', () => {
  const P = 'PASS' + 'WORD'
  for (const line of [`+      - POSTGRES_${P}=correcthorsebattery`, `      - "POSTGRES_${P}=correcthorsebattery"`]) assert.ok(scanCredentials(line).length, line)
  for (const line of [`POSTGRES_${P}_FILE: /run/secrets/db_${P}`, `      - "POSTGRES_${P}_FILE=/run/secrets/db"`, `      - POSTGRES_${P}=\${DB_${P}}`]) assert.deepEqual(scanCredentials(line), [], line)
})
