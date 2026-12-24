import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createJsonExclusive, readJsonSafe, writeJsonAtomic } from '../src/atomic.mjs'
import { fetchGhHistory, saveGhHistory } from '../src/gh-history.mjs'
import { findTools, PLACEHOLDER, writeStarter } from '../src/init.mjs'
import { isMain } from '../src/is-main.mjs'
import { auditReadiness } from '../src/readiness.mjs'
import { addFailureMode, diagnoseSymptom, loadKb } from '../src/rca.mjs'

function folder(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-edge-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

test('readJsonSafe gives the fallback for a missing, damaged or folder path', (t) => {
  const dir = folder(t, { 'bad.json': '{', 'null.json': 'null' })
  for (const name of ['none.json', 'bad.json', '.']) assert.equal(readJsonSafe(join(dir, name), 'fb'), 'fb', name)
  assert.equal(readJsonSafe(join(dir, 'none.json')), null)
  assert.equal(readJsonSafe(join(dir, 'null.json'), 'fb'), null, 'a stored null is a value')
})

test('writeJsonAtomic creates parents and replaces the file without leftovers', (t) => {
  const dir = folder(t)
  const file = join(dir, 'a/b/c.json')
  writeJsonAtomic(file, { n: 1 })
  writeJsonAtomic(file, { n: 2 })
  assert.equal(readFileSync(file, 'utf8'), '{\n  "n": 2\n}\n')
  assert.deepEqual(readdirSync(join(dir, 'a/b')), ['c.json'])
})

test('createJsonExclusive keeps the first value and cleans up after itself', (t) => {
  const dir = folder(t)
  const file = join(dir, 'x.json')
  assert.equal(createJsonExclusive(file, 1), true)
  assert.equal(createJsonExclusive(file, 2), false)
  assert.equal(readFileSync(file, 'utf8'), '1\n')
  assert.deepEqual(readdirSync(dir), ['x.json'])
})

test('findTools reports every tool it looks for as missing when none is installed', () => {
  const asked = []
  const found = findTools({ find: (bin) => { asked.push(bin); return null } })
  assert.equal(asked.length, 4)
  assert.equal(found.length, 4)
  assert.ok(found.every((tool) => tool.path === null && typeof tool.preset === 'boolean'))
})

test('writeStarter leaves unknown command lines empty and names the file it cannot write', (t) => {
  const dir = folder(t, { plain: 'a file' })
  const file = join(dir, 'tasks.json')
  assert.equal(writeStarter(file, [PLACEHOLDER, 'other-tool']), true)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).tools, { [PLACEHOLDER]: { bin: '', args: [] }, 'other-tool': { bin: 'other-tool', args: [] } })
  assert.throws(() => writeStarter(join(dir, 'plain', 'tasks.json'), []), /Could not write .*tasks\.json/)
})

test('isMain follows links and is false for no script, another script or a missing one', (t) => {
  const dir = folder(t, { 'real.mjs': '', 'other.mjs': '' })
  symlinkSync(join(dir, 'real.mjs'), join(dir, 'link.mjs'))
  const url = pathToFileURL(join(dir, 'real.mjs')).href
  const saved = [...process.argv]
  t.after(() => { process.argv.splice(0, process.argv.length, ...saved) })
  for (const [argv, expected] of [[join(dir, 'link.mjs'), true], [join(dir, 'real.mjs'), true], [join(dir, 'other.mjs'), false], [join(dir, 'gone.mjs'), false], [undefined, false]]) {
    if (argv === undefined) process.argv.length = 1
    else process.argv[1] = argv
    assert.equal(isMain(url), expected, String(argv))
  }
  process.argv[1] = fileURLToPath(import.meta.url)
  assert.equal(isMain('not-a-url'), false)
})

test('auditReadiness scores an empty folder low and passes at exactly 80', (t) => {
  const empty = auditReadiness(folder(t))
  assert.deepEqual([empty.score, empty.ok], [10, false])
  const base = { 'AGENTS.md': '', 'README.md': '', 'test/a': '', 'workflow.yaml': '' }
  const exact = auditReadiness(folder(t, base))
  assert.deepEqual([exact.score, exact.ok], [80, true])
  assert.equal(auditReadiness(folder(t, { ...base, '.gitignore': '', 'kb/failure-modes.json': '{}' })).score, 100)
})

test('fetchGhHistory rejects output that is not JSON', async () => {
  await assert.rejects(fetchGhHistory({ repos: ['o/r'], exec: async () => ({ stdout: 'nope' }) }), SyntaxError)
})

test('saveGhHistory refuses bad repo names before fetching and fetches a repeated repo once', async (t) => {
  let calls = 0
  const exec = async () => { calls += 1; return { stdout: '[]' } }
  const file = join(folder(t), 'h.json')
  for (const repos of [undefined, []]) await assert.rejects(saveGhHistory(file, { repos, exec }), /at least one/)
  for (const bad of ['r', 'a/b/c', '-a/b', 'a/b c', '']) await assert.rejects(saveGhHistory(file, { repos: ['o/r', bad], exec }), /not an owner\/name/, bad)
  assert.equal(calls, 0)
  const saved = await saveGhHistory(file, { repos: ['O/R', 'o/r'], exec })
  assert.deepEqual([calls, saved.prs, saved.runs], [2, 0, 0])
})

test('loadKb gives an empty catalog for a missing file but not for an unreadable path', (t) => {
  const dir = folder(t)
  assert.deepEqual(loadKb(join(dir, 'none.json')).modes, [])
  assert.throws(() => loadKb(dir), { code: 'EISDIR' })
})

test('diagnoseSymptom skips a broken pattern and filters by archetype', () => {
  const mode = (id, over = {}) => ({ id, archetype: 'worktree-git', pattern: 'boom', remediation: id, ...over })
  const kb = { modes: [mode('bad', { pattern: '(' }), mode('other', { archetype: 'cli-adapter' }), mode('hit')] }
  const r = diagnoseSymptom({ symptom: 'BOOM', archetype: 'worktree-git', kb })
  assert.deepEqual([r.matchedModes.map((m) => m.id), r.nextStep, r.affectedComponents.map((c) => c.name)], [['hit'], 'hit', ['worktree']])
  assert.equal(diagnoseSymptom().method, 'first_principles_rca')
})

test('addFailureMode requires every field', (t) => {
  const file = join(folder(t), 'kb.json')
  const entry = { id: 'F', archetype: 'a', pattern: 'p', title: 't', remediation: 'r' }
  for (const key of Object.keys(entry)) assert.throws(() => addFailureMode(file, { ...entry, [key]: undefined }), /Required fields/, key)
})

test.todo('BUG: a catalog entry without a pattern matches nothing (src/rca.mjs builds an empty regex that matches everything)', () => {
  const r = diagnoseSymptom({ symptom: 'anything', kb: { modes: [{ id: 'F', archetype: 'a' }] } })
  assert.deepEqual(r.matchedModes, [])
})

test.todo('BUG: a failed atomic write leaves no temporary file (src/atomic.mjs writeJsonAtomic has no cleanup)', (t) => {
  const dir = folder(t, { 'target.json/keep': '' })
  assert.throws(() => writeJsonAtomic(join(dir, 'target.json'), 1))
  assert.deepEqual(readdirSync(dir), ['target.json'])
})
