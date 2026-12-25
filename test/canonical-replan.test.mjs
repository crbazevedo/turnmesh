import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { admitTask } from '../src/contract.mjs'
import { validateRoadmap, projectRoadmap, renderBacklogMarkdown } from '../src/roadmap.mjs'
import { createIntakeProposal, assessRoadmapImpact, applyIntakeDecision } from '../src/intake.mjs'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const roadmap = () => JSON.parse(read('roadmap.json'))
const ids = [195, 196, 198, 199, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 213].map(n => 'TMR-' + n)
const batch = new Set(['TMR-212', ...ids])
const byId = doc => new Map(doc.stories.map(s => [s.id, s]))
const required = {
  'TMR-195': ['TMR-185'], 'TMR-196': ['TMR-185'], 'TMR-198': ['TMR-186'],
  'TMR-199': ['TMR-186'], 'TMR-201': ['TMR-187', 'TMR-203'],
  'TMR-202': ['TMR-201', 'TMR-203'], 'TMR-203': ['TMR-187'],
  'TMR-204': ['TMR-186', 'TMR-187'],
  'TMR-205': ['TMR-185', 'TMR-206', 'TM-130', 'TM-141', 'TM-143'],
  'TMR-206': ['TMR-185', 'TM-141', 'TM-143'],
  'TMR-207': ['TMR-190', 'TMR-191', 'TMR-201', 'TMR-202', 'TMR-205', 'TMR-206'],
  'TMR-208': ['TMR-205', 'TMR-206'], 'TMR-209': ['TMR-205', 'TMR-206', 'TM-199'],
  'TMR-210': ['TMR-190', 'TMR-191', 'TMR-201', 'TMR-202', 'TMR-207', 'TM-194'],
  'TMR-211': ['TMR-188', 'TMR-189', 'TMR-193'],
  'TMR-213': ['TMR-185', 'TM-019', 'TM-044', 'TM-074'],
  'TM-203': ['TMR-209'],
  'TMR-192': ['TMR-201', 'TMR-202', 'TMR-205', 'TMR-206', 'TMR-207', 'TMR-208']
}

test('canonical intake maps every issue once and does not promote pending refinement', () => {
  const doc = roadmap(), stories = byId(doc)
  for (const id of ids) {
    const s = stories.get(id)
    assert.ok(s, 'missing mapped story ' + id)
    const link = 'https://github.com/crbazevedo/turnmesh/issues/' + id.slice(4)
    assert.equal(s.evidence, link)
    assert.equal(doc.stories.filter(x => x.evidence === link).length, 1)
    assert.ok(['S', 'M'].includes(s.effort), id)
    assert.equal(admitTask({ ...s.contract, taskId: id }).action, 'admit', id)
    assert.equal(typeof s.refinement?.pending, 'boolean', id)
    if (s.refinement.pending) {
      assert.ok(['backlog', 'bloqueada'].includes(s.status), id + ' was promoted before refinement')
      assert.equal(s.assignment, undefined, id)
      assert.equal(s.execution?.outcome, undefined, id)
      assert.equal(s.refinement.plannedSpec, 'docs/specs/' + id + '.md')
      assert.ok(s.refinement.plannedTests.length > 0, id)
      assert.ok(s.refinement.missing.length > 0, id)
      assert.ok(s.refinement.plannedTests.every(path => s.contract.writeScope.includes(path)), id)
      assert.ok(s.contract.writeScope.includes(s.refinement.plannedSpec), id)
    }
  }
})

test('safety prerequisites are explicit and pending intake is not dispatch-ready', () => {
  const doc = roadmap(), stories = byId(doc)
  const valid = validateRoadmap(doc)
  assert.equal(valid.ok, true, JSON.stringify(valid.errors))
  for (const [id, deps] of Object.entries(required)) {
    const s = stories.get(id)
    assert.ok(s, id)
    // A later explicit refinement may supersede the initial proposed edges.
    if (ids.includes(id) && !s.refinement?.pending) continue
    for (const dep of [...deps, ...(ids.includes(id) ? ['TMR-212'] : [])]) {
      assert.ok(s.dependsOn.includes(dep), id + ' needs ' + dep)
    }
    assert.equal(new Set(s.dependsOn).size, s.dependsOn.length, id)
  }
  const ready = new Set(projectRoadmap(doc).parallelizable.map(s => s.id))
  for (const id of ids) if (stories.get(id).refinement.pending) assert.ok(!ready.has(id), id)
  assert.equal(read('BACKLOG.md'), renderBacklogMarkdown(doc))
})

test('the roadmap validator rejects a dangling prerequisite and a dependency cycle', () => {
  const doc = roadmap()
  const broken = structuredClone(doc)
  const s = byId(broken).get('TMR-201')
  assert.ok(s)
  s.dependsOn.push('TMR-nonexistent')
  assert.equal(validateRoadmap(broken).ok, false)
  const cyclic = structuredClone(doc)
  const map = byId(cyclic)
  map.get('TMR-201').dependsOn = ['TMR-202']
  map.get('TMR-202').dependsOn = ['TMR-201']
  const result = validateRoadmap(cyclic)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some(e => e.includes('cycle')))
})

test('hypothetical intake impact is inspectable without applying or promoting a live proposal', t => {
  const doc = roadmap(), stories = byId(doc)
  for (const id of batch) assert.ok(stories.has(id), id)
  // Remove this intake batch and its proposed reverse edges to obtain the
  // pre-intake scenario. This is a serial model, not a measured schedule.
  const baseline = doc.stories.filter(s => !batch.has(s.id))
    .map(s => ({ ...s, dependsOn: (s.dependsOn || []).filter(id => !batch.has(id)) }))
  const original = new Set(baseline.map(s => s.id))
  const working = [...baseline]
  const pending = [...batch].map(id => stories.get(id))
  const gateIds = [], shiftedIds = new Set(), riskIds = new Set(), criticalIds = new Set()
  const opts = { capacityPerDay: 1, now: Date.parse('2026-12-25T21:40:00Z') }
  while (pending.length) {
    const known = new Set(working.map(s => s.id))
    const index = pending.findIndex(s => s.dependsOn.every(id => known.has(id)))
    assert.notEqual(index, -1, 'intake dependency order is invalid')
    const [s] = pending.splice(index, 1)
    const proposal = createIntakeProposal({ ...s, source: 'user', workstream: s.workstreamId })
    const impact = assessRoadmapImpact(proposal, working, opts)
    if (impact.requiresGate) {
      gateIds.push(s.id)
      assert.ok(impact.gateOptions.includes('defer'))
      const deferred = applyIntakeDecision(proposal, working, 'defer', opts)
      assert.equal(deferred.event.type, 'intake.deferred')
      assert.ok(!deferred.roadmap.some(x => x.id === s.id))
    }
    for (const x of impact.shifted) if (original.has(x.id)) shiftedIds.add(x.id)
    for (const x of impact.deadlineRisks) riskIds.add(x.id)
    for (const x of impact.criticalImpacts) criticalIds.add(x.id)
    // Only the in-memory scenario advances. Actual stories stay unchanged.
    working.push({ ...s, status: 'backlog' })
  }
  t.diagnostic(JSON.stringify({
    scenario: 'hypothetical_serial_unit_capacity', actualCapacity: 'unknown',
    gateIds, shiftedExistingIds: [...shiftedIds], riskIds: [...riskIds],
    criticalIds: [...criticalIds]
  }))
  assert.equal(working.length, doc.stories.length)
  assert.deepEqual(roadmap(), doc)
})
