import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DISCOVERY_LOOPS } from '../src/discovery.mjs'
import { auditOuterLoops } from '../src/loop-fsm.mjs'

const T0 = Date.parse('2026-12-24T00:00:00Z')
const at = (min) => new Date(T0 + min * 60000).toISOString()
const ran = DISCOVERY_LOOPS.map((loop) => ({ type: 'discovery_run', loop, at: at(0) }))
const audit = (events, nowMin) => auditOuterLoops({ events, now: T0 + nowMin * 60000 })
const gaps = (events, nowMin) => audit(events, nowMin).findings.find((f) => f.id === 'SELF-IDLE-GAP')?.actual.match(/\d+m(?= from)/g) ?? []
const added = { type: 'task_added', task: { id: 'A' }, at: at(0) }
const started = { type: 'task_dispatched', taskId: 'A', harness: 'claude', at: at(1) }

test('with nothing to check the audit says so and is not ok', () => {
  for (const input of [undefined, {}, { events: [] }, { dispatches: [{ harness: 'claude' }] }]) {
    const res = auditOuterLoops(input)
    assert.deepEqual([res.ok, res.findingCount], [false, 0])
    assert.match(res.reason, /nothing to check/)
  }
  const checked = audit(ran, 5)
  assert.deepEqual([checked.ok, 'reason' in checked], [true, false])
})

test('idle gaps are reported, including the time since the last event', () => {
  assert.deepEqual(gaps([...ran, { type: 'note', at: at(108) }], 160), ['108m', '52m'])
  assert.deepEqual(gaps(ran, 20), [], 'exactly the limit is not longer than it')
  assert.deepEqual(gaps(ran, 21), ['21m'])
  assert.deepEqual(gaps([...ran, { type: 'note', at: at(200) }], 5), [], 'time that has not passed yet is not idle')
})

test('time while a task is running is not idle', () => {
  const done = { type: 'task_completed', taskId: 'A', at: at(90) }
  assert.deepEqual(gaps([added, started], 120), [])
  assert.deepEqual(gaps([added, started, done], 120), ['30m'])
  assert.deepEqual(gaps([added, started], 300), ['179m'], 'a task silent for two hours no longer counts as running')
  const blocked = { type: 'task_status', taskId: 'A', status: 'bloqueada', at: at(10) }
  assert.deepEqual(gaps([added, started, blocked], 60), ['50m'], 'a blocked task is not running')
  const other = [{ ...added, task: { id: 'B' } }, { ...started, taskId: 'B' }]
  assert.deepEqual(gaps([added, started, ...other, done], 100), [], 'another task still runs')
})

test('events out of order or without a time do not invent or hide a gap', () => {
  assert.deepEqual(gaps([...ran, { type: 'note', at: at(30) }, { type: 'note', at: at(15) }], 40), [])
  assert.deepEqual(gaps([added, started, { type: 'task_completed', taskId: 'A' }], 61), ['60m'])
  assert.deepEqual(gaps([{ type: 'note', at: at(30) }, { ...added, at: at(5) }, { ...started, at: at(6) }], 28), [])
  assert.deepEqual(gaps([{ ...added, at: at(2) }, started], 60), [], 'started, by a clock that stepped back, before it was added')
})

test('discovery loops without a recorded run are named', () => {
  const [finding] = audit([ran[0]], 5).findings
  assert.deepEqual([finding.id, finding.actual], ['SELF-DISCOVERY-NEVER-RAN', DISCOVERY_LOOPS.slice(1).join(', ')])
})

test('self-reflect --log reads the log, also from a pipe, and refuses a missing one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'self-reflect-'))
  try {
    const log = join(dir, 'events.jsonl')
    writeFileSync(log, JSON.stringify({ type: 'note', at: new Date(Date.now() - 65 * 60000).toISOString() }) + '\n')
    const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
    const cli = (...args) => spawnSync(process.execPath, [CLI, 'self-reflect', ...args], { encoding: 'utf8' })
    const ids = (res) => JSON.parse(res.stdout).findings.map((f) => f.id)
    const both = ['SELF-IDLE-GAP', 'SELF-DISCOVERY-NEVER-RAN']
    assert.deepEqual(ids(cli('--log', log)), both)
    assert.deepEqual(ids(cli('{"ciFailures":[{"runId":"r1"}]}', '--log', log)), ['SELF-UNTRACKED-CI', ...both])
    const piped = spawnSync('sh', ['-c', 'cat "$1" | "$2" "$3" self-reflect --log /dev/stdin', 'sh', log, process.execPath, CLI], { encoding: 'utf8' })
    assert.deepEqual(ids(piped), both, piped.stderr)
    const missing = cli('--log', join(dir, 'none.jsonl'))
    assert.deepEqual([missing.status, missing.stdout], [1, ''])
    assert.equal(cli('--log').status, 1)
    assert.equal(JSON.parse(cli('{}').stdout).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
