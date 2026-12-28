// Design conformance only. Treat the spec as data and supply independent example verdicts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { projectState } from '../src/events.mjs'
import { admitTask } from '../src/contract.mjs'
import { projectRoadmap, renderBacklogMarkdown, validateRoadmap } from '../src/roadmap.mjs'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const spec = read('docs/specs/TMR-241.md')
const rules = new Map()
for (const row of spec.split('## Transition table v1\n')[1].split('\n## ')[0].split('\n')) {
  if (!row.startsWith('| ') || row.startsWith('| From ') || row.startsWith('| ---')) continue
  const [from, event, to, needs] = row.slice(2, -2).split(' | ')
  for (const state of from.split(' ')) {
    const key = state + '/' + event
    assert.ok(!rules.has(key), 'duplicate ' + key)
    rules.set(key, { to: to === 'same' ? state : to, needs: needs.split(' ') })
  }
}

function step(state, event, proof = '') {
  const rule = rules.get(state + '/' + event)
  return rule && rule.needs.every(k => proof.split(' ').includes(k)) ? rule.to : null
}

const pass = 'current evidence independent children settled'
const close = pass + ' reconciled authority'

test('agent entry reaches a versioned design target with explicit ownership', () => {
  assert.ok(read('AGENTS.md').includes('docs/architecture.md#accountable-cases-v1'))
  const sections = read('docs/architecture.md').split(/^## Accountable cases v1$/m)
  assert.equal(sections.length, 2)
  const section = sections[1].split(/^## /m)[0]
  assert.match(section, /design target/i)
  assert.ok(section.includes('specs/TMR-241.md'))
  assert.ok(section.includes('accountable owner'))
})

test('one planning story, bounded contract and exact derived backlog', () => {
  const doc = JSON.parse(read('roadmap.json'))
  const matches = doc.stories.filter(s => s.evidence === 'https://github.com/crbazevedo/turnmesh/issues/241')
  assert.deepEqual(matches.map(s => s.id), ['TMR-241'])
  const [story] = matches
  assert.deepEqual(story.dependsOn, ['TMR-238'])
  assert.deepEqual([story.priority, story.effort], ['P1', 'S'])
  assert.equal(admitTask({ taskId: story.id, ...story.contract }).action, 'admit')
  assert.equal(validateRoadmap(doc).ok, true)
  assert.equal(renderBacklogMarkdown(doc), read('BACKLOG.md'))
  if (story.refinement?.pending) {
    assert.ok(['backlog', 'bloqueada'].includes(story.status))
    assert.ok(!projectRoadmap(doc).parallelizable.some(s => s.id === story.id))
  }
})

test('a delegated case can recover, change owner, return for repair and close', () => {
  let state = 'new'
  for (const [event, proof, expected] of [
    ['propose', 'intent owner watch', 'proposed'],
    ['admit', 'plan authority owner watch', 'admitted'],
    ['claim', 'authority ack eligible watch', 'owned'],
    ['offer', 'scope eligible watch', 'offered'],
    ['refuse', 'reason watch', 'owned'],
    ['offer', 'scope eligible watch', 'offered'],
    ['accept', 'ack eligible reservation watch', 'working'],
    ['wait', 'reason watch', 'waiting'],
    ['overdue', 'alarm watch', 'recovering'],
    ['escalate', 'alarm watch', 'recovering'],
    ['transfer', 'authority successor ack eligible watch', 'recovering'],
    ['resume', 'plan authority owner ack eligible settled reconciled watch', 'owned'],
    ['start', 'eligible reservation watch', 'working'],
    ['submit', 'current evidence watch', 'verifying'],
    ['reject', 'current independent reason settled watch', 'owned'],
    ['start', 'eligible reservation watch', 'working'],
    ['submit', 'current evidence watch', 'verifying'],
    ['verify', pass + ' watch', 'accepted'],
    ['close', close, 'closed'],
    ['reopen', 'authority reason revision owner watch', 'recovering']
  ]) {
    const previous = state
    state = step(state, event, proof)
    assert.equal(state, expected, event)
    for (const fact of proof.split(' ')) {
      // Missing proof must fail even if every other fact was supplied.
      const partial = proof.split(' ').filter(p => p !== fact).join(' ')
      assert.equal(step(previous, event, partial), null, event + ' needs ' + fact)
    }
  }
})

test('lost acknowledgement, changed terms and incomplete transfer preserve obligations', () => {
  for (const state of ['proposed', 'admitted', 'owned', 'offered', 'working', 'waiting', 'verifying', 'accepted'])
    assert.equal(step(state, 'overdue', 'alarm watch'), 'recovering')
  assert.equal(step('recovering', 'retryIntake', 'unadmitted owner watch'), 'proposed')
  assert.equal(step('waiting', 'continue', 'current eligible reservation watch'), 'working')
  assert.equal(step('offered', 'start', 'eligible reservation watch'), null)
  assert.equal(step('recovering', 'accept', 'ack eligible reservation watch'), null)
  for (const state of ['offered', 'working', 'waiting']) {
    assert.equal(step(state, 'transfer', 'authority successor eligible watch'), null)
    assert.equal(step(state, 'transfer', 'authority successor ack eligible watch'), state)
  }
  assert.equal(step('accepted', 'drift', 'conflict watch'), 'recovering')
  assert.equal(step('recovering', 'close', close), null)
  for (const [key, rule] of rules) {
    if (!['closed', 'declined', 'cancelled', 'superseded'].includes(rule.to))
      assert.ok(rule.needs.includes('watch'), key)
    if (rule.to === 'closed') assert.equal(key, 'accepted/close')
    if (rule.to === 'accepted' && !key.endsWith('/transfer')) assert.equal(key, 'verifying/verify')
  }
})

test('task exit and successful children alone cannot accept the parent', () => {
  const task = { id: 'child', status: 'pronta' }
  const replay = projectState([{ type: 'task_added', task },
    { type: 'task_dispatched', taskId: task.id, harness: 'fixture' },
    { type: 'task_completed', taskId: task.id, evidence: 'exit 0' }])
  assert.equal(replay.tasks[0].status, 'concluida')
  assert.equal(step('working', 'close', close), null)
  assert.equal(step('verifying', 'verify', 'children watch'), null)
  assert.equal(step('accepted', 'close', close.replace('children', '')), null)
})

test('decline, cancellation and replacement are distinct from delivery', () => {
  assert.equal(step('proposed', 'decline', 'authority reason'), 'declined')
  const proof = 'authority reason disposed settled'
  assert.equal(step('waiting', 'cancel', proof), 'cancelled')
  assert.equal(step('waiting', 'cancel', 'authority reason settled'), null)
  for (const state of ['proposed', 'admitted', 'owned', 'offered', 'working', 'waiting', 'verifying', 'accepted', 'recovering']) {
    assert.equal(step(state, 'replace', proof + ' ack'), null)
    assert.equal(step(state, 'replace', proof + ' successor'), null)
    assert.equal(step(state, 'replace', proof + ' successor ack'), 'superseded')
  }
  for (const state of ['declined', 'cancelled', 'superseded']) assert.equal(step(state, 'close', close), null)
})
