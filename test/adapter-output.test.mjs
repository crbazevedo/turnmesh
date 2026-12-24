import test from 'node:test'
import assert from 'node:assert/strict'
import { runCliAdapter } from '../src/adapters.mjs'
import { classifyFailure } from '../src/triage.mjs'

const run = (script, opts) => runCliAdapter({ bin: process.execPath, args: ['-e', script], ...opts })

test('a successful run keeps all of its long output', () => {
  const r = run("process.stdout.write('x'.repeat(3 * 1024 * 1024)); process.stderr.write('y'.repeat(2 * 1024 * 1024))")
  assert.deepEqual([r.ok, r.exitCode, r.error, r.stdout.length, r.stderr.length], [true, 0, null, 3 * 1024 * 1024, 2 * 1024 * 1024])
})

test('each way a run can stop is reported as itself', () => {
  const big = run("process.stdout.write('x'.repeat(5000))", { maxOutputBytes: 1000 })
  assert.deepEqual([big.ok, big.exitCode], [false, 1])
  assert.match(big.error, /output too large/)

  const both = "process.stdout.write('x'.repeat(600)); process.stderr.write('y'.repeat(600))"
  assert.deepEqual([run(both, { maxOutputBytes: 1000 }).ok, run(both, { maxOutputBytes: 2000 }).ok], [false, true], 'the limit covers both streams together')

  const slow = run('setTimeout(() => {}, 60000)', { timeoutMs: 200 })
  assert.deepEqual([slow.ok, slow.exitCode], [false, 124])
  assert.equal(classifyFailure({ status: 'falhou', block: slow.error }).category, 'timeout_unresponsive')

  const missing = runCliAdapter({ bin: 'turnmesh-no-such-program' })
  assert.deepEqual([missing.ok, missing.exitCode], [false, 127])
  assert.equal(run('process.exit(3)').exitCode, 3)
})

test('a run stopped for time is not ok even if it exits cleanly', () => {
  const r = run("process.on('SIGTERM', () => process.exit(0)); console.log('up'); setInterval(() => {}, 1000)", { timeoutMs: 1500 })
  assert.deepEqual([r.stdout, r.ok, r.exitCode], ['up', false, 124])
})
