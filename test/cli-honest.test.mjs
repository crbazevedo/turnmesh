import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' })
const refused = (args, why) => {
  const res = run(...args)
  assert.notEqual(res.status, 0, args.join(' '))
  assert.match(res.stderr, why, args.join(' '))
  assert.doesNotMatch(res.stderr, /\n {4}at /, 'a message, not a stack trace')
  return res
}

test('a mistyped command fails, asking for help does not', () => {
  assert.match(refused(['landgate', 'TM-1'], /Unknown command: landgate/).stdout, /^Usage/)
  for (const args of [[], ['help'], ['--help'], ['-h']]) assert.equal(run(...args).status, 0, args.join(' '))
})

test('an option without its value fails', () => {
  refused(['dispatch-plan', '[]', '--pointers'], /Missing value for --pointers/)
  refused(['dispatch-plan', '[]', '--pointers', ''], /Missing value for --pointers/)
  refused(['analytics', '--gh-cache', '--pointers', 'x.json'], /Missing value for --gh-cache/)
  refused(['rca', 'boom', '--archetype'], /Missing value for --archetype/)
})

test('a log or folder that is not there fails, and a real one is read', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'events.jsonl')
  const missing = join(dir, 'missing')
  for (const cmd of ['run-eval', 'replay', 'events']) {
    refused([cmd, missing], /No event log at/)
    refused([cmd], /Name the event log/)
  }
  for (const sub of ['list', 'validate', 'due', 'open-actions', 'new-retro', 'new-planning']) refused(['rituals', sub, '--dir', missing], /no such folder/)
  for (const sub of ['list', 'validate', 'open-actions']) refused(['rituals', sub, '--write', '--dir', missing], /no such folder/)
  const roadmap = join(dir, 'roadmap.json')
  writeFileSync(roadmap, '{"stories":[]}')
  refused(['rituals', 'due', '--write', '--dir', missing, '--roadmap', roadmap], /no such folder/)
  for (const extra of [[], ['--write']]) refused(['rituals', 'import-retros', roadmap, '--dir', missing, ...extra], /no retro found/)
  refused(['analytics', '--rituals', missing], /no such folder/)
  assert.equal(existsSync(missing), false)

  writeFileSync(log, ['a', 'b'].map((id, i) => JSON.stringify({ seq: i + 1, at: '2026-12-24T00:00:00Z', type: 'task_added', task: { id, title: id } })).join('\n') + '\n')
  assert.equal(JSON.parse(run('events', log).stdout).length, 2)
  assert.equal(JSON.parse(run('run-eval', log).stdout).tasksTotal, 2)
  assert.equal(JSON.parse(run('replay', log, '--at', '1').stdout).tasks.length, 1)
  refused(['replay', log, '--at', 'last'], /--at needs an event number/)
  refused(['replay', log, '--at'], /Missing value for --at/)
})
