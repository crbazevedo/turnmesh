import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJsonExclusive } from '../src/atomic.mjs'
import { createPlanning, createRetro, loadRituals, nextRitualSeq, openActions, ritualsDue, parseRetrosMarkdown, renderRitualMarkdown, validateRitual } from '../src/rituals.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const NOW = '2026-12-24T03:00:00.000Z'
const ROADMAP = {
  projects: [{ id: 'turnmesh', weight: 2 }, { id: 'recoturn', weight: 2 }],
  workstreams: [{ id: 'ws-t', project: 'turnmesh' }, { id: 'ws-r', project: 'recoturn' }],
  stories: [
    { id: 'T-1', workstreamId: 'ws-t', status: 'concluida' },
    { id: 'T-2', workstreamId: 'ws-t', status: 'pronta', effort: 'S', priority: 'P0', dependsOn: ['T-1'] },
    { id: 'T-3', workstreamId: 'ws-t', status: 'pronta', dependsOn: ['T-2'] },
    { id: 'T-4', workstreamId: 'ws-t', status: 'pronta' },
    { id: 'R-1', workstreamId: 'ws-r', status: 'pronta' }
  ]
}

test('parseRetrosMarkdown reads both retro formats and keeps action status honest', () => {
  const [a, b] = parseRetrosMarkdown([
    '# Retrospectives', '',
    '## Retro 001 — 2026-12-23 (First)', '### What went well', '- shipped', '### What slipped', '1. **late** ritual',
    '### Preventive actions (implemented now)', '- added gate', '',
    '## Retro 002 (2026-12-24)', '- **What went well:**', '  - reviews', '- **What hurt / bugs caught:**', '  - **`BUG-1`:** drift',
    '- **Preventive actions:**', '  - keep reviewing'
  ].join('\n'))
  assert.equal(a.title, 'Retro 001: First')
  assert.deepEqual(a.sections.slipped, ['**late** ritual'])
  assert.equal(a.actions[0].status, 'done')
  assert.equal(b.at, '2026-12-24T00:00:00.000Z')
  assert.deepEqual(b.sections.slipped, ['**`BUG-1`:** drift'])
  assert.equal(b.actions[0].status, 'open')
  assert.ok(validateRitual(a).ok && validateRitual(b).ok)
  assert.throws(() => parseRetrosMarkdown('## Retro 003 — 2026-12-24\nprose only'), /no recognizable sections/)
})

test('createRetro includes only PRs merged since the previous retro', () => {
  const pr = (number, mergedAt) => ({ repo: 'acme/turnmesh', number, title: `t${number}`, mergedAt })
  const retro = createRetro({
    roadmap: ROADMAP, now: NOW, seq: 2,
    previous: { id: 'retro-001', at: '2026-12-24T01:00:00.000Z' },
    prs: [pr(3, '2026-12-24T02:30:00Z'), pr(1, '2026-12-24T00:30:00Z'), pr(2, '2026-12-24T02:00:00Z')]
  })
  assert.deepEqual(retro.window.prs, ['turnmesh#2', 'turnmesh#3'])
  assert.equal(retro.links[0].url, 'https://github.com/acme/turnmesh/pull/2')
  assert.equal(retro.metrics.done, 1)
  assert.match(validateRitual(retro).errors[0], /at least one wentWell or slipped/)
  retro.sections.wentWell.push('reviewed')
  assert.deepEqual(validateRitual(retro), { ok: true, errors: [] })
})

test('createPlanning interleaves projects by weight and surfaces open dependencies', () => {
  const plan = createPlanning({ roadmap: ROADMAP, now: NOW, seq: 1, assignments: [{ taskId: 'T-2', harness: 'grok' }] })
  assert.deepEqual(plan.committed.map((c) => c.storyId), ['T-2', 'T-3', 'R-1', 'T-4'])
  assert.equal(plan.committed[0].harness, 'grok')
  assert.deepEqual(plan.risks, ['T-3 waits on T-2'])
  assert.ok(validateRitual(plan).ok)
})

test('validateRitual rejects malformed records', () => {
  const good = createPlanning({ roadmap: ROADMAP, now: NOW, seq: 1 })
  const bad = (patch) => validateRitual({ ...good, ...patch }).ok
  assert.equal(bad({ id: 'retro-001' }), false)
  assert.equal(bad({ id: '../planning-001' }), false)
  assert.equal(bad({ at: 'yesterday' }), false)
  assert.equal(bad({ at: '2026-02-30T00:00:00Z' }), false)
  assert.equal(bad({ id: 'planning-1000' }), true)
  assert.equal(bad({ actions: [{ id: 'A1', text: 'x', status: 'maybe' }] }), false)
  assert.equal(validateRitual(null).ok, false)
})

test('ritualsDue asks for a retro only after new work, and a planning only for unplanned stories', () => {
  const t0 = Date.parse('2026-01-01T00:00:00Z')
  const at = (min) => new Date(t0 + min * 60000).toISOString()
  const retro = { type: 'retro', at: at(0), committed: [] }
  const planning = { type: 'planning', at: at(0), committed: [{ storyId: 'A' }] }
  const roadmap = { stories: [{ id: 'A', status: 'pronta' }, ...['B', 'C'].map((id) => ({ id, status: 'concluida', execution: { completedAt: at(30) } }))] }
  const types = (over) => ritualsDue({ rituals: [retro, planning], roadmap, now: t0 + 90 * 60000, ...over }).map((d) => d.type)
  assert.deepEqual(types(), ['retro'])
  assert.deepEqual(types({ now: t0 + 59 * 60000 }), [], 'interval not reached')
  assert.deepEqual(types({ roadmap: { stories: [] } }), [], 'nothing finished')
  assert.deepEqual(types({ roadmap: { stories: [] }, prs: [{ mergedAt: at(-5) }, { mergedAt: at(200) }] }), [], 'outside the window')
  assert.deepEqual(types({ roadmap: { stories: [] }, prs: [{ mergedAt: at(5) }, { mergedAt: at(6) }] }), ['retro'])
  const own = { stories: [roadmap.stories[1]] }
  assert.deepEqual(types({ roadmap: own, prs: [{ mergedAt: at(5) }] }), [], 'the retro\'s own story and pull request')
  assert.deepEqual(types({ rituals: [retro] }), ['retro', 'planning'])
  assert.deepEqual(types({ rituals: [], roadmap: own }), ['retro'], 'first run')
})

test('rituals due --write records the planning once and never writes a retro', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-due-'))
  try {
    const roadmap = join(dir, 'roadmap.json')
    writeFileSync(roadmap, JSON.stringify(ROADMAP))
    const run = () => JSON.parse(spawnSync(process.execPath, [CLI, 'rituals', 'due', '--write', '--dir', join(dir, 'r'), '--roadmap', roadmap], { encoding: 'utf8' }).stdout).due
    assert.equal(run().find((d) => d.type === 'planning').recorded, 'planning-001')
    assert.equal(run().some((d) => d.type === 'planning'), false)
    assert.deepEqual(readdirSync(join(dir, 'r')), ['planning-001.json'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a record that already exists is never replaced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-excl-'))
  try {
    const file = join(dir, 'a.json')
    assert.deepEqual([createJsonExclusive(file, { v: 1 }), createJsonExclusive(file, { v: 2 })], [true, false])
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).v, 1)
    assert.deepEqual(readdirSync(dir), ['a.json'], 'no temporary files left')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('rendered retro markdown parses back to the same content', () => {
  const [r] = parseRetrosMarkdown('## Retro 004 — 2026-12-24 (Loop)\n### What went well\n- a\n### What slipped\n- b\n### Decisions\n- d\n### Action items\n- c\n')
  assert.deepEqual(r.sections.decisions, ['d'])
  const [back] = parseRetrosMarkdown(renderRitualMarkdown(r).replaceAll('\n', '\r\n'))
  assert.deepEqual({ ...back, summary: r.summary }, r)
})

test('rituals CLI writes once, refuses overwrite, and fails validation on a bad file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-rituals-'))
  const cli = (...args) => spawnSync(process.execPath, [CLI, 'rituals', ...args, '--dir', dir], { encoding: 'utf8' })
  try {
    const roadmap = join(dir, '..', `${dir.split('/').pop()}-roadmap.json`)
    writeFileSync(roadmap, JSON.stringify(ROADMAP))
    assert.equal(cli('new-planning', '--roadmap', roadmap, '--write').status, 0)
    assert.equal(cli('new-planning', '--roadmap', roadmap, '--write').status, 0)
    rmSync(roadmap)
    const { rituals } = loadRituals(dir)
    assert.deepEqual(rituals.map((r) => r.id), ['planning-002', 'planning-001'])
    assert.equal(nextRitualSeq(rituals, 'planning'), 3)
    const before = readFileSync(join(dir, 'planning-001.json'), 'utf8')
    assert.equal(cli('add', join(dir, 'planning-001.json')).status, 1)
    assert.equal(readFileSync(join(dir, 'planning-001.json'), 'utf8'), before)
    assert.equal(cli('validate').status, 0)
    writeFileSync(join(dir, 'retro-009.json'), '{')
    assert.equal(cli('validate').status, 1)
    assert.equal(cli('show', '../../package').status, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('adding a retro can be retried after a failed log write without duplicating it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-rituals-log-'))
  try {
    const retros = join(dir, 'RETROS.md')
    const draft = join(dir, 'draft.txt')
    const [retro] = parseRetrosMarkdown('## Retro 001 — 2026-12-24\n### What went well\n- a\n')
    writeFileSync(draft, JSON.stringify(retro))
    const add = (log) => spawnSync(process.execPath, [CLI, 'rituals', 'add', draft, '--dir', join(dir, 'r'), '--retros', log], { encoding: 'utf8' }).status
    assert.equal(add(dir), 1) // a directory cannot be appended to
    assert.equal(loadRituals(join(dir, 'r')).rituals.length, 0)
    writeFileSync(retros, `# Retrospectives\n\n${renderRitualMarkdown(retro)}`)
    assert.equal(add(retros), 0)
    assert.equal(readFileSync(retros, 'utf8').match(/## Retro 001/g).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('openActions follows references between retros and skips actions that have a story', () => {
  const retro = (n, hour, actions) => ({ id: `retro-00${n}`, type: 'retro', at: `2026-12-24T0${hour}:00:00Z`, actions: actions.map(([id, status, text, storyId = null]) => ({ id, status, text, storyId })) })
  const list = [
    retro(3, 3, [['A1', 'done', 'Closed it (retro-001 A1).'], ['A2', 'open', 'Say it better (retro-001 A2, retro-002 A1)'], ['A3', 'open', 'Mentions retro-001 A3 (blocked by retro-001 A3)'], ['A4', 'done', 'Sub action (retro-001 A3.1)']]),
    retro(1, 1, [['A1', 'open', 'one'], ['A2', 'open', 'two'], ['A3', 'open', 'three'], ['A4', 'open', 'four', 'T-1'], ['A5', 'open', 'five', 'T-9'], ['A6', 'open', 'too early (retro-003 A2)'], ['A7', 'done', 'seven'], ['A10', 'open', 'ten'], ['A3.1', 'open', 'part of three']]),
    retro(2, 2, [['A1', 'open', 'again'], ['A2', 'open', 'self (retro-002 A2)']]),
    { id: 'planning-001', type: 'planning', at: NOW, actions: [{ id: 'A1', status: 'open', text: 'not a retro' }] }
  ]
  const before = JSON.stringify(list)
  assert.deepEqual(openActions(list, ROADMAP.stories).map((a) => `${a.retro} ${a.action}`), ['retro-001 A3', 'retro-001 A5', 'retro-001 A6', 'retro-001 A10', 'retro-002 A2', 'retro-003 A2', 'retro-003 A3'])
  assert.equal(JSON.stringify(list), before, 'input order is kept')
  assert.deepEqual(openActions([]), [])
  const res = spawnSync(process.execPath, [CLI, 'rituals', 'open-actions'], { encoding: 'utf8' })
  assert.equal(res.status, 0)
  assert.equal(JSON.parse(res.stdout).some((a) => a.retro === 'retro-007'), false, 'retro 008 settled both')
})
