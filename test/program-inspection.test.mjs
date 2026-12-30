import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseYamlSubset } from '../src/yaml-subset.mjs'
import { planProactiveCascade } from '../src/workflow-loader.mjs'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const yaml = read('workflows/program.yaml')
const { nodes, inspection } = parseYamlSubset(yaml)
const skill = read('skills/turnmesh-program/SKILL.md')

test('entry: read-only route before setup at both entry points', () => {
  for (const [path, setup] of [['AGENTS.md', 'node src/cli.mjs doctor'], ['README.md', 'git clone']]) {
    const text = read(path)
    const start = text.indexOf(setup)
    assert.ok(start > 0)
    assert.match(text.slice(0, start), /read-only/i)
  }
  assert.match(read('README.md').split('git clone')[0], /AGENTS\.md/)
  assert.match(read('skills/turnmesh/SKILL.md').split('## Mandatory Turn Loop')[0], /read-only/i)
})

test('source: first visit has one ordered path and no implicit projection', () => {
  const intro = read('AGENTS.md').split('node src/cli.mjs doctor')[0]
  const order = ['README.md', 'skills/turnmesh/SKILL.md', 'roadmap.json', 'skills/turnmesh-program/SKILL.md', 'workflows/program.yaml']
  let last = -1
  for (const source of order) {
    const i = intro.indexOf(source)
    assert.ok(i > last, source)
    last = i
  }
  assert.match(skill, /BACKLOG\.md/)
  assert.match(skill, /review:.*comment:/)
  assert.match(skill, /refill/)
})

test('order: topology stays compatible with the shared program', () => {
  const order = ['bootstrap', 'goals', 'changes', 'next', 'plan', 'verify']
  assert.deepEqual(planProactiveCascade(yaml).waves, order.map(id => [id]))
  assert.deepEqual(nodes.map(n => n.needs), order.map((_, i) => i ? [order[i-1]] : []))
})

test('evidence: each checkpoint states a question and observable outputs', () => {
  const required = [
    ['binding', 'role', 'capabilities'], ['goal', 'proof', 'prerequisites'],
    ['coverage', 'obligations', 'effects'], ['eligible', 'holds', 'protected'],
    ['allowedNow', 'proposedNext', 'owner', 'revisit'], ['cut', 'verdict', 'restart']
  ]
  nodes.forEach((node, i) => {
    assert.match(node.question, /\?$/)
    for (const name of required[i]) assert.ok(node.outputs.includes(name), node.id + '/' + name)
  })
})

test('restart: discard the suffix at the earliest affected checkpoint', () => {
  function retained(changes) {
    const at = nodes.findIndex(n => changes.some(c => n.invalidateOn.includes(c)))
    return (at < 0 ? nodes : nodes.slice(0, at)).map(n => n.id)
  }
  assert.deepEqual(retained(['binding']), [])
  assert.deepEqual(retained(['intent']), ['bootstrap'])
  assert.deepEqual(retained(['quota', 'evidence']), ['bootstrap', 'goals'])
  assert.deepEqual(retained(['eligibility']), ['bootstrap', 'goals', 'changes'])
  for (const input of ['grant', 'reservation']) {
    assert.deepEqual(retained([input]), ['bootstrap', 'goals'])
    assert.deepEqual(retained([input, 'role']), [])
  }
  assert.equal(retained(['alternative']).length, 4)
  assert.equal(retained(['verification']).length, 5)
})

// Exercise the documented first-match policy. No activity or grant is dispatched.
function decision(...conditions) {
  const rule = inspection.find(row => conditions.includes(row.when) || row.when === 'otherwise')
  return [rule.allowedNow, rule.proposedNext]
}

test('decision: one disputed link changes the proposal while authority stays fixed', () => {
  assert.deepEqual(decision('scopeMissing'), ['inspect', 'refine'])
  assert.deepEqual(decision('scopeMissing', 'disputed'), ['inspect', 'reconcile'])
  assert.deepEqual(decision('disputed', 'scopeMissing'), ['inspect', 'reconcile'])
  assert.deepEqual(decision('disputed', 'noAccess'), ['wait', 'wait'])
  assert.deepEqual(decision('missingEvidence', 'scopeMissing'), ['inspect', 'inspect'])
})

test('recovery: hold an uncertain effect and allow a useful check after access returns', () => {
  assert.deepEqual(decision('uncertainEffect', 'missingEvidence'), ['inspect', 'reconcile'])
  assert.deepEqual(decision('noAccess', 'uncertainEffect'), ['wait', 'wait'])
  assert.deepEqual(decision(), ['inspect', 'inspect'])
  assert.deepEqual(decision('externalHold'), ['inspect', 'wait'])
  for (const rule of inspection) {
    assert.ok(['inspect','wait'].includes(rule.allowedNow))
    assert.ok(['inspect','wait','refine','reconcile'].includes(rule.proposedNext))
  }
})
