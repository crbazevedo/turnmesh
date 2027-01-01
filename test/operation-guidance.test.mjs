import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

test('C1: local display, state writes and credentialed inspection', () => {
  const architecture = read('docs/architecture.md')
  assert.match(architecture, /local panel/)
  assert.match(architecture, /turnmesh-remote/)
  assert.doesNotMatch(architecture + read('docs/claims.md'), /no dashboard|no UI code/i)
  const panel = read('docs/panel.md')
  for (const term of ['snapshot.json', 'pointers.json', 'last-availability.json', 'coordinator-alive.json', 'settings.json', 'TM_LEASE']) assert.ok(panel.includes(term), term)
  assert.match(panel, /status.*heartbeat/)
  assert.doesNotMatch(panel, /writes only/)
})

test('C2: the local fallback and optional outbound decision have different costs', () => {
  const doc = read('docs/decisions.md')
  assert.doesNotMatch(doc, /no command here calls a model/i)
  for (const term of ['OPENAI_API_KEY', 'input JSON', 'dailyLimitUsd', 'UTC', 'fallback', 'events.jsonl', 'stand-in'])
    assert.ok(doc.includes(term), term)
  assert.ok(read('docs/claims.md').includes('src/decide.mjs'))
})

test('C3: status alone cannot prove vacancy or authorize writes', () => {
  const handoff = read('skills/turnmesh-handoff/SKILL.md')
  assert.match(handoff, /missing.*availability/i)
  assert.doesNotMatch(handoff, /append .*coordinator_handoff/)
  assert.match(handoff, /workflow\.example\.yaml/)
  assert.match(handoff, /isolated publisher/i)
  for (const path of ['AGENTS.md', 'skills/turnmesh/SKILL.md']) {
    const text = read(path)
    assert.ok(text.includes('turnmesh-remote-sdlc'))
    assert.ok(text.includes('workflow.example.yaml'))
  }
})
