import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { reviewPurpose, purposeBinding } from '../src/purpose.mjs'
import { applyProposalToRoadmap } from '../src/intake.mjs'
import { applyDecompositionToRoadmap } from '../src/decompose.mjs'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const doc = JSON.parse(read('roadmap.json'))
const now = 1000
const change = { id: 'change', title: 'Keep the pause in this workspace' }
const idea = {
  project: 'turnmesh', goal: 'choice', author: 'proposer', scope: 'local', origin: 'preference', evidenceScope: 'local',
  effect: 'pause', beneficiary: 'current owner', benefit: 'save credits for the Friday review',
  proof: 'one local pause, unchanged routes elsewhere', evidence: 'local choice',
  revisit: 'check after renewal', observedAt: 900, expiresAt: 1200
}
const shared = { ...idea, scope: 'product', evidenceScope: 'product', origin: 'study', effect: 'change',
  beneficiary: 'new teams', benefit: 'a pause in one team preserves routes elsewhere',
  evidence: 'paired synthetic workspaces with interchangeable participants',
  proof: 'the other workspace still completes an independently reviewed draft' }
const critique = { reviewer: 'other', objection: 'a reviewer may be unavailable',
  alternative: 'defer one noncritical job', progress: true, reason: 'retains Friday capacity' }
function record(subject = change, aim = idea, criticism = critique, decision = 'accept') {
  const review = { idea: aim, critique: criticism, decision, owner: 'owner', decidedAt: 950 }
  return { ...review, binding: purposeBinding(doc, subject, review) }
}
const assess = (patch, criticism, decision) =>
  reviewPurpose(doc, change, record(change, { ...idea, ...patch }, criticism, decision), now)

test('C1 local preferences and retros cannot become defaults through repetition or agreement', () => {
  for (const tool of ['codex', 'claude', 'another']) {
    assert.equal(assess({ tool }).verdict, 'aligned')
    for (const origin of ['preference', 'retrospective']) {
      const result = assess({ tool, origin, scope: 'product' })
      assert.equal(result.verdict, 'negotiate')
      assert.equal(result.next, 'keep-local')
      assert.equal(result.authorized, false)
      assert.deepEqual(result.effects, [])
    }
  }
  assert.equal(assess({ scope: 'product', origin: 'study', effect: 'exclude-brand' }).verdict, 'negotiate')
  for (const patch of [{ goal: 'lost' }, { proof: '' }, { benefit: '' }, { beneficiary: '' },
    { evidence: '' }, { observedAt: 951 }, { expiresAt: now }, { project: 'other' }])
    assert.notEqual(assess(patch).verdict, 'aligned')
})

test('C2 negotiate a narrower alternative, require a distinct critic and revisit drift', () => {
  for (const patch of [{ reviewer: idea.author }, { objection: '' }, { alternative: '' },
    { progress: false }, { reason: '' }])
    assert.notEqual(assess({}, { ...critique, ...patch }).verdict, 'aligned')
  for (const decision of ['revise', 'decline', 'pending'])
    assert.notEqual(assess({}, critique, decision).verdict, 'aligned')
  const old = structuredClone(record())
  const stale = { ...record(change, idea, critique, 'decline'), decision: 'accept' }
  assert.equal(reviewPurpose(doc, change, stale, now).verdict, 'refresh')
  const changed = structuredClone(doc)
  changed.projects[0].program.goals[0].proof = 'new goal'
  assert.equal(reviewPurpose(changed, change, old, now).verdict, 'refresh')
  assert.equal(reviewPurpose(doc, { ...change, title: 'broader' }, old, now).verdict, 'refresh')
  old.critique.reason = 'different'
  assert.equal(reviewPurpose(doc, change, old, now).verdict, 'refresh')
  const limit = { ...shared, origin: 'observation', effect: 'capability',
    evidence: 'sample-v1 replay refused invoke and accepted a manual brief',
    proof: 'keep the manual path when invoke is unavailable' }
  assert.notEqual(assess(limit).verdict, 'aligned')
  assert.equal(assess({ ...limit, operation: 'invoke', adapter: 'sample-v1', fallback: 'manual' }).verdict, 'aligned')
  assert.equal(assess({}).authorized, false)
})

test('C3 managed intake keeps the accepted plan on hold and binds the target without a default harness', () => {
  const target = { workstreamId: 'ws-intake-sdlc', milestoneId: 'ms-tm-remote-planning', kind: 'code', harness: null }
  const options = { ...target, now: new Date(now).toISOString() }
  delete options.harness
  const admit = args => applyProposalToRoadmap(doc, change, 'accept', { ...options, ...args })
  assert.throws(() => admit({}), /Purpose/)
  const subject = { proposal: change, decision: 'accept', target }
  assert.throws(() => admit({ purpose: record(subject, { ...idea, scope: 'product' }) }), /keep-local/)
  const relabeled = { ...idea, origin: 'study', scope: 'product', effect: 'change' }
  assert.throws(() => admit({ purpose: record(subject, relabeled) }), /evidence-scope/)
  const purpose = record(subject, shared)
  assert.throws(() => admit({ purpose: record(subject) }), /local/)
  assert.throws(() => admit({ purpose, harness: 'override' }), /Purpose/)
  assert.throws(() => admit({ purpose, now: new Date(1200).toISOString() }), /Purpose/)
  const result = admit({ purpose })
  assert.equal(result.doc.stories.at(-1).assignment, undefined)
  assert.ok(!JSON.stringify(result.doc).includes(critique.reason))
  assert.equal(applyProposalToRoadmap(doc, change, 'defer').doc, doc)
})

test('C3 every child needs a contribution, inherited policy and its own binding', () => {
  const children = ['piece-a', 'piece-b'].map(id => ({ id, title: id, workstreamId: 'ws-intake-sdlc',
    milestoneId: 'ms-tm-remote-planning', effort: 'S' }))
  const options = { now: new Date(now).toISOString() }
  const apply = purposes => applyDecompositionToRoadmap(doc, change, children, { ...options, purposes })
  const records = children.map((child, index) => record({ epic: change, child },
    { ...shared, proof: index ? 'other workspace keeps a reviewer' : 'first workspace saves capacity' }))
  assert.throws(() => apply([records[0]]), /Purpose/)
  assert.throws(() => apply(records.slice().reverse()), /Purpose/)
  assert.equal(apply(records).summary.addedCount, 2)
  assert.equal(doc.stories.some(s => s.id === 'piece-a'), false)
  for (const skill of ['turnmesh', 'turnmesh-decompose', 'turnmesh-proactive', 'turnmesh-intake'])
    assert.match(read('skills/' + skill + '/SKILL.md'), /turnmesh-program\/SKILL.md#purpose-review/)
  assert.doesNotMatch(read('skills/turnmesh/SKILL.md'), /never .codex./i)
})

test('C3 an unrelated opt-in leaves the unlabelled legacy workstream alone', () => {
  const source = structuredClone(doc)
  const ws = source.workstreams.find(w => w.id === 'ws-intake-sdlc')
  delete ws.project
  const options = { workstreamId: ws.id, milestoneId: 'ms-tm-remote-planning', now: new Date(now).toISOString() }
  const target = { workstreamId: ws.id, milestoneId: options.milestoneId, kind: 'code', harness: null }
  const subject = { proposal: change, decision: 'accept', target }
  const apply = purpose => applyProposalToRoadmap(source, change, 'accept', { ...options, purpose })
  assert.throws(() => apply(), /Purpose/)
  const review = record(subject, shared)
  review.binding = purposeBinding(source, subject, review)
  assert.equal(apply(review).doc.stories.at(-1).id, change.id)
  source.projects[0].id = 'another'
  source.workstreams.forEach(w => { if (w.project === 'turnmesh') delete w.project })
  assert.equal(apply().doc.stories.at(-1).id, change.id)
})
