import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_HARNESS_FLEET as fleet } from '../../src/dispatch-policy.mjs'
import { DEFAULT_CAPABILITIES as roles } from '../../src/router.mjs'
import { planRun, TOOL_PRESETS } from '../../src/run.mjs'

const guide = readFileSync(new URL('harness-capabilities.md', import.meta.url), 'utf8')
const rows = guide.split('\n').filter(row => row.startsWith('| `')).map(row =>
  row.split('|').slice(1, -1).map(cell => cell.trim()))
const command = { bin: 'placeholder', args: ['{prompt}'] }
const plan = (id, tool, kind) => planRun({
  tools: { [id]: tool }, tasks: [{ id: 'only', prompt: 'offline', kind }]
}, { find: bin => bin, antigravity: { url: 'http://127.0.0.1:1/' } })

test('C1 every planner entry has one sourced row with the real local defaults', () => {
  assert.deepEqual(rows.map(row => row[0].replaceAll('`', '')).sort(), Object.keys(fleet).sort())
  assert.deepEqual(Object.keys(fleet).sort(), Object.keys(roles).sort())
  for (const [key, planner, count, launch, result, native] of rows) {
    const id = key.slice(1, -1)
    const { enabled, capacity } = fleet[id]
    assert.equal(planner, String(capacity) + (enabled ? '' : ' (off)'))
    const tool = id in TOOL_PRESETS || id === 'antigravity' ? {} : command
    const run = plan(id, tool, roles[id][0])
    assert.equal(run.ok, true, id)
    assert.equal(String(run.tools[0].capacity), count, id)
    assert.equal(plan(id, tool, 'code').ok, roles[id].includes('code'), id)
    if (tool === command) assert.equal(plan(id, {}, roles[id][0]).ok, false, id)
    assert.match(launch, /\]\(\.\.\/\.\.\/src\//)
    assert.match(result, /exit|HTTP/)
    assert.match(native, /https:\/\/|unknown/)
  }
})

test('C2 account limits and unproven termination stay unknown', () => {
  assert.ok(rows.length)
  for (const row of rows) {
    assert.equal(row.length, 7)
    assert.equal(row[6], 'unknown')
  }
  assert.match(guide, /termination.*unknown/i)
  assert.match(guide, /no live/i)
  assert.equal(plan('claude', { enabled: false }, 'code').ok, false)
  assert.equal(plan('antigravity', command, 'code').tools[0].capacity, 2)
})
