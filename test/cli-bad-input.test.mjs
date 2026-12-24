import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
// The parser quotes this input in its message, line break included.
const BAD = '{"a":\nbad}'

const dir = mkdtempSync(join(tmpdir(), 'turnmesh-bad-input-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const missing = join(dir, 'missing.json')
const bad = join(dir, 'bad.json')
const good = join(dir, 'good.json')
const folder = join(dir, 'folder')
const state = join(dir, 'state')
writeFileSync(bad, BAD)
writeFileSync(good, '{"stories":[],"findings":[]}')
mkdirSync(folder)

/** One line on stderr that names the input, nothing on stdout, exit code 1 or 2. */
function refused(args, name, code, cwd = dir) {
  const label = JSON.stringify(args)
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' })
  assert.equal(res.status, code, `${label}: ${res.stderr}`)
  assert.match(res.stderr, /^[^\n]+\n$/, label)
  assert.ok(res.stderr.includes(name), `${label} must name ${name}: ${res.stderr}`)
  assert.equal(res.stdout, '', label)
}

// [arguments before the file, arguments after it, exit code]
const JSON_FILES = [
  [['run'], [], 1],
  [['roadmap', 'validate'], [], 1],
  [['roadmap', 'project'], [], 1],
  [['roadmap', 'export-md'], [], 1],
  [['qa', 'validate'], [], 1],
  [['qa', 'run'], [], 1],
  [['qa', 'report'], [], 1],
  [['staging', 'validate'], [], 1],
  [['analytics', '--gh-cache'], [], 1],
  [['analytics', '--pointers'], [], 1],
  [['analytics', '--roadmap'], [], 1],
  [['dispatch-plan', '[]', '--pointers'], [], 1],
  [['bug-intake', '[]', '--roadmap'], [], 1],
  [['retro-sync'], [], 1],
  [['outcome', 'S0', '{}'], [], 1],
  [['refill'], [], 2],
  [['outcomes'], [], 2],
  [['discovery-record', state, '{}'], [], 1],
  [['rituals', 'add'], ['--dir', folder], 1],
  [['rituals', 'new-retro', '--prs'], [], 1],
  [['rituals', 'new-retro', '--pointers'], [], 1],
  ...['new-retro', 'new-planning', 'due', 'open-actions'].map((sub) => [['rituals', sub, '--roadmap'], [], 1])
]

test('a JSON file that is missing, damaged or a folder is named in one line', () => {
  for (const [before, after, code] of JSON_FILES) {
    for (const file of [missing, bad, folder]) refused([...before, file, ...after], file, code)
  }
})

test('a text file that is missing or a folder is named in one line', () => {
  const files = [[['run-eval'], 1], [['replay'], 1], [['events'], 1], [['handoff-status'], 2], [['cascade-plan'], 1], [['readme-check'], 1], [['review-triage'], 2], [['rituals', 'import-retros'], 1]]
  for (const [args, code] of files) {
    for (const file of [missing, folder]) refused([...args, file], file, code)
  }
  const retro = fileURLToPath(new URL('../rituals/retro-012.json', import.meta.url))
  refused(['rituals', 'add', retro, '--dir', join(dir, 'records'), '--retros', folder], folder, 1)
  for (const [args, code] of [[['analytics', '--rituals'], 1], [['rituals', 'list', '--dir'], 1], [['refill', '--dir'], 2]]) {
    for (const file of [missing, good]) refused([...args, file], file, code)
  }
})

test('a log may come through a pipe', () => {
  const log = join(dir, 'events.jsonl')
  writeFileSync(log, '{"seq":1,"type":"task_added","task":{"id":"t1"}}\n')
  for (const cmd of ['events', 'replay']) {
    const res = spawnSync('sh', ['-c', 'cat "$1" | "$2" "$3" "$4" /dev/stdin', 'sh', log, process.execPath, CLI, cmd], { encoding: 'utf8' })
    assert.match(res.stdout, /t1/, res.stderr)
  }
})

test('the roadmap.json of the current folder is named when it cannot be read', () => {
  const damaged = join(dir, 'damaged')
  mkdirSync(damaged)
  writeFileSync(join(damaged, 'roadmap.json'), BAD)
  for (const args of [['landing-check', 'S0'], ['land-gate', 'S0'], ['land-gate-pr', 'fix: x (S0)']]) {
    for (const cwd of [folder, damaged]) refused(args, 'roadmap.json', 2, cwd)
  }
})

test('a JSON argument that cannot be read is named in one line', () => {
  for (const cmd of ['intake-assess', 'intake-apply', 'proactive-check', 'next-wakeup', 'loop-policy', 'loop', 'outer-loops', 'self-reflect', 'kb-add']) refused([cmd, BAD], '<json>', 1)
  refused(['kb-add'], '<json>', 1)
  refused(['meta', 'create', BAD], '<json>', 1)
  refused(['loop-fsm', 'bug_hunt', BAD], '<json>', 1)
  refused(['match', BAD], '<task-json>', 1)
  refused(['dispatch-plan', BAD], '<tasks-json-array-or-obj>', 1)
  refused(['story-plan', BAD], '<story-json>', 1)
  refused(['story-plan', '{}', BAD], '<overrides-json>', 1)
  refused(['bug-intake', BAD], '<bug-json-or-array>', 1)
  refused(['admit', BAD], '<contract>', 2)
  refused(['admit', '{}', BAD], '<json>', 2)
  refused(['scope-check', BAD], '<contract>', 2)
  refused(['landing-check', BAD], '<contract>', 2)
  refused(['review-triage', good, BAD], '<json>', 2)
  refused(['outcome', 'S0', BAD, good], '<json>', 1)
  refused(['coordinate', state, 'add', BAD], '<json>', 1)
  refused(['discovery-record', state, BAD, good], '<json>', 1)
})
