import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addFailureMode, diagnoseSymptom } from '../src/rca.mjs'

const entry = { id: 'FM-1', archetype: 'event-store', pattern: 'boom', title: 'Boom', remediation: 'Fix it' }

function catalog(t, text) {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-kb-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'kb.json')
  if (text !== undefined) writeFileSync(path, text)
  return { path, read: () => readFileSync(path, 'utf8'), modes: () => JSON.parse(readFileSync(path, 'utf8')).modes }
}

test('a damaged catalog is an error and is left as it is', (t) => {
  for (const text of ['{"modes":[{"id":"FM-0"},]}', '<<<<<<< HEAD', '', 'null', '[]', '{}', '{"modes":{}}']) {
    const { path, read } = catalog(t, text)
    assert.throws(() => addFailureMode(path, entry), /damaged/, text)
    assert.throws(() => diagnoseSymptom({ symptom: 'boom', kbPath: path }), /damaged/, 'not the same as knowing nothing')
    assert.equal(read(), text)
  }
})

test('a missing catalog starts a new one, and later entries are added to it', (t) => {
  const { path, modes } = catalog(t)
  assert.equal(diagnoseSymptom({ symptom: 'boom', kbPath: path }).method, 'first_principles_rca')
  assert.equal(existsSync(path), false)
  addFailureMode(path, entry)
  addFailureMode(path, { ...entry, id: 'FM-2' })
  assert.deepEqual(modes().map((m) => m.id), ['FM-1', 'FM-2'])
})

test('updating an entry keeps what the update does not mention', (t) => {
  const { path, modes } = catalog(t)
  addFailureMode(path, { ...entry, checks: ['look here'], hits: 4, autoRecover: true })
  addFailureMode(path, { ...entry, title: 'Bigger boom' })
  assert.deepEqual(modes(), [{ ...entry, checks: ['look here'], hits: 4, autoRecover: true, title: 'Bigger boom' }])
})

test('an entry that could never match is refused', (t) => {
  const { path } = catalog(t)
  for (const bad of [{ ...entry, pattern: '(' }, { ...entry, title: '' }, null]) assert.throws(() => addFailureMode(path, bad))
  assert.equal(existsSync(path), false)
})
