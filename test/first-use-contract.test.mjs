import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { admitTask } from '../src/contract.mjs'

const read = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url)))
const roadmap = read('roadmap.json')
const examples = () => read('docs/specs/TM-220-cases.json')
const goals = roadmap.projects.find(p => p.id === 'turnmesh').program.goals

test('TM-220 refines first use once and leaves capability and continuity work in their own goals', () => {
  const matches = roadmap.stories.filter(s => s.id === 'TM-220')
  assert.equal(matches.length, 1)
  const [s] = matches
  assert.equal(s.priority, 'P0')
  assert.deepEqual(s.dependsOn, ['TM-216'])
  assert.deepEqual(s.contract.doneCriteria.map(c => c.id), ['C1', 'C2', 'C3', 'C4'])
  assert.equal(admitTask({ ...s.contract, taskId: s.id }).action, 'admit')
  assert.equal(s.refinement.spec, 'docs/specs/TM-220.md')
  assert.ok(goals.find(g => g.id === 'first-use').stories.includes(s.id))
  for (const [issue, goal] of [[320, 'choice'], [321, 'wake']]) {
    const story = 'TMR-' + issue
    const refs = goals.filter(g => g.intake?.includes(issue) || g.stories?.includes(story))
    assert.deepEqual(refs.map(g => g.id), [goal])
    const intake = refs[0].intake?.includes(issue) ? 1 : 0
    assert.equal(roadmap.stories.filter(s => s.id === story).length + intake, 1)
  }
})

// These are independent expectations for a future preview, not production routing code.
test('C1–C3 example set distinguishes finding, declaring, proposing and previewing', () => {
  const rows = examples().previews
  const expected = {
    found: 'check-sign-in', none: 'local-example', website: 'manual-brief',
    proactive: 'review-proposal', build: 'preview', disabled: 'keep-disabled',
    otherAccount: 'reconnect', expired: 'renew-grant', unknownPrice: 'check-cost',
    selfReview: 'choose-reviewer', noLoop: 'check-loop', deniedVault: 'skip-credentials'
  }
  assert.equal(rows.length, Object.keys(expected).length)
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.id, r.next])), expected)
  for (const row of rows) {
    assert.deepEqual(row.effects, [])
    if (row.next === 'preview') {
      assert.equal(row.evidence, 'verified')
      assert.equal(row.permission, 'matched')
      assert.equal(row.direction, 'invoke')
      assert.equal(row.cost, 'included')
      assert.ok(row.owner && row.worker && row.check && row.resource && row.result)
      assert.notEqual(row.worker, row.reviewer)
    }
  }
})

test('C4 examples keep safety decisions visible when guidance ends or is declined', () => {
  const tips = examples().tips
  assert.deepEqual(tips.map(r => r.minutes), [-1, 0, 15, 119, 120, 240])
  assert.ok(tips.some(r => r.optOut && r.minutes >= 0 && r.minutes < 120))
  for (const r of tips) {
    assert.equal(r.visible, r.minutes >= 0 && r.minutes < 120 && !r.optOut)
    assert.equal(r.safetyVisible, true)
  }
})
