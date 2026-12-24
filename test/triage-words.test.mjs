import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyFailure, triageTasks } from '../src/triage.mjs'

const kind = (block) => classifyFailure({ status: 'falhou', block }).category
const all = (category, texts) => { for (const text of texts) assert.equal(kind(text), category, text) }

test('a crash is not hidden by look-alike words', () => all('process_crash', [
  'Author: Ana\nexit code 1', '1429 tests, exit code 1', '429 tests passed\nexit code 1', 'at run (src/a.mjs:429:12)\nexit code 1', 'at run (src/a.mjs:401)\nsegfault',
  'FAIL src/auth/login.test.mjs\nexit code 1', 'authored by the team, exit code 2', 'src/quota.mjs changed\nexit code 1', 'catalogin, exit code 1',
  'setTimeout is not defined, exit code 1', 'changhung crashed', 'took 401 ms, exit code 3', 'error: 4290 rows, exit code 1',
  'Tests  1 failed | 428 passed (429)\nexit code 1', 'Tests  1 failed | 400 passed (401)\nexit code 1', 'FAIL test/user-login-form.test.mjs\nexit code 1',
  'login.test.mjs failed, exit code 1', 'in src/auth, exit code 1', 'C:\\repo\\auth\\quota.py crashed', 'cd /srv/login/app && exit code 1', 'clearTimeout(id), exit code 1',
  'Found 429 errors in 12 files.\nexit code 2', 'Found 401 errors.\nexit code 2', "main.cpp(429): error C2065: 'x'\nexit code 2", 'main.cpp(401): error C2065\nexit code 2',
  '429 Error(s)\nexit code 1', '401 Error(s)\nexit code 1', 'query returned 429 rows\nexit code 1', 'error: 429 tests failed\nexit code 1', 'FAIL app/(auth)/page.test.tsx\nexit code 1', 'cd ./auth && npm test\nexit code 1',
  'SyntaxError at line 401: invalid syntax, exit code 1', 'failed at line 429: error in expression, exit code 1', 'compiled with 429 warnings, exit code 1', 'query returned 429,310 rows, exit code 1',
  'Login.svelte:12:3 Unexpected token, exit code 1', 'auth.gradle: failed, exit code 1', "Cannot find module 'next-auth', exit code 1", '> mocha --timeout 10000\n1 failing\nexit code 1',
  'src/app.py:1:10: E401 Multiple imports on one line\nexit code 1', 'TypeError: x\n    at Timeout._onTimeout (/app/a.js:1:2)\n    at listOnTimeout (node:internal/timers:581:17)\nexit code 1', 'FAILED tests/test_auth.py::test_login - assert 500 == 200\nexit code 1', '--- FAIL: TestLogin (0.00s)\nexit code 1', '{ exitCode: 1, timedOut: false }, exit code 1', '{"timedOut":false}, exit code 1',
  'TypeError: api.login is not a function\nexit code 1', 'ReferenceError: loginUser is not defined\nexit code 1', '  File "/srv/views.py", line 12, in login\nKeyError\nexit code 1',
  'Collecting google-auth\nerror: subprocess-exited-with-error\nexit code 1', 'test auth::tests::parses_header ... FAILED\nexit code 101', "TypeError: Cannot read properties of undefined (reading 'login')\nexit code 1",
  '    --- FAIL: TestUserService/login (0.00s)\nexit code 1', 'FAIL: test_rejects_empty (tests.test_views.LoginTests.test_rejects_empty)\nexit code 1'
]))

test('look-alikes are ignored in every field', () => {
  const line = 'test auth::tests::x ... FAILED'
  assert.equal(classifyFailure({ status: 'falhou', block: 'exit code 101' }, { logText: line }).category, 'process_crash')
  assert.equal(classifyFailure({ status: 'falhou', block: line, error: 'exit code 101' }).category, 'process_crash')
})

test('real quota, login and timeout failures are still recognized', () => {
  // 'parada desde' is Portuguese on purpose: it matches input ("stopped since").
  all('rate_limit', ['You hit your 5-hour limit', 'rate limit', 'rate_limit: x', '{"type":"rate_limit_error"}', 'Rate limited', 'insufficient_quota', 'Quota exceeded.', 'HTTP 429', 'HTTP/1.1 429 Too Many Requests',
    '429 too many requests', 'status: 429', '"status":429,', 'status_code=429', 'statusCode: 429', 'Error 429', 'API returned 429', 'quota (429) mid-tick', 'usage limit reached, resets 10am', 'out of credits', 'exit code 1: 429 rate exceeded', 'Error: quotaExceeded', 'RateLimitError: slow down', '429 status code (no body)', 'Request failed (429)', 'src/a.mjs:3 HTTP 429', 'npm error code E429', 'responded with a status of 429 ()', 'failed (429 client error)', 'The server responded with 429', 'API quota/rate limit exceeded', '{"type":"usage_limit_reached","resets_at":1766570400}', 'HTTPError: 429', 'Downloading https://example.com/pkg.tgz failed: 429 Too Many Requests\nexit code 1', '<Response [429]>\nexit code 1', 'API Error: Request rejected (429) · this may be a temporary capacity issue'])
  all('auth_required', ['not logged in', 'Please login.', 'please log in', 'authentication_error', 'auth required', 'OAuth token expired', 'token has expired', 'Unauthorized', '401 Unauthorized', 'HTTP 401', 'status 401', 'Invalid API key · Please run /login', 'Failed to authenticate with the API', 'Authorization required', '401 Incorrect API key provided', 'UnauthorizedError', 'login failed at src/a.mjs:3', 'Error authenticating with the registry', 'User is not authorized', 'Failed to authorize the request', 'npm error code E401\nexit code 1', 'responded with a status of 401 ()', 'Please reauthenticate.', 'Received 401 from the API', 'Invalid login/password', 'APIError: 401', 'Installing dependencies failed: 401 Unauthorized\nexit code 1', 'GET https://api.github.com/user: 401 Bad credentials []', '<Response [401]>\nexit code 1', 'OAuthError', 'oauth2: "invalid_grant" "Token has been expired or revoked."'])
  all('timeout_unresponsive', ['timeout: the run was stopped at timeoutMs', 'request timed out', 'process hung', '{ timedOut: true }', 'asyncio.exceptions.TimeoutError\nexit code 1', 'connect ETIMEDOUT 10.0.0.1:443', 'APITimeoutError', 'Net::ReadTimeout with #<TCPSocket:(closed)>\nexit code 1', 'parada desde 10h'])
})

test('silence is measured from the last update', () => {
  const now = Date.parse('2026-12-24T01:00:00Z')
  const at = (min) => new Date(now + min * 60000).toISOString()
  const found = (item) => triageTasks([{ id: 'x', status: 'em_curso', ...item }], { now, staleSec: 600 }).findings.map((f) => f.evidence)
  assert.deepEqual(found({ dispatchedAt: at(-30), updatedAt: at(-1) }), [])
  assert.match(found({ dispatchedAt: at(-30), updatedAt: at(-20) })[0], /for 1200s/)
  assert.deepEqual(found({ updatedAt: at(-1), block: 'timeout: no answer' }), [])
  assert.match(found({ startedAt: at(-30) })[0], /for 1800s/)
  assert.deepEqual(found({ updatedAt: at(-9.993) }), [], 'just inside the limit')
  assert.deepEqual(found({ dispatchedAt: 'unknown' }), [], 'an unreadable time is not silence')
})

test('a huge log is read quickly', () => {
  const started = Date.now()
  for (const text of ['-'.repeat(1e6), 'x'.repeat(1e6), 'a.'.repeat(5e5), '/a'.repeat(5e5), 'limit '.repeat(2e5)]) assert.equal(kind(text), 'unknown')
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`)
})
