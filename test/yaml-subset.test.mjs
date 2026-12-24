import test from 'node:test'
import assert from 'node:assert/strict'
import { assessRoadmapImpact } from '../src/intake.mjs'
import { parseOuterLoopsYaml, planProactiveCascade } from '../src/workflow-loader.mjs'
import { parseYamlSubset } from '../src/yaml-subset.mjs'

test('reads the YAML that workflow files use', () => {
  assert.deepEqual(parseYamlSubset(`
# comment
version: 1 # one
name: 'a # b'   # not cut inside quotes
url: http://x.test/#top
note: don't stop # here
"quoted key": "x: y, z"
empty:
flags: [true, false, null, -3, 1.5, "a, b", [c]]
map: { on: x, deep: { n: 2 }, list: [1, 2] }
same:
- a
- b
deep:
    list:
      - id: one   # item
        needs:
          - x
          - y
      -
        id: two
      - plain text
`), {
    version: 1, name: 'a # b', url: 'http://x.test/#top', note: "don't stop", 'quoted key': 'x: y, z', empty: null,
    flags: [true, false, null, -3, '1.5', 'a, b', ['c']], map: { on: 'x', deep: { n: 2 }, list: [1, 2] },
    same: ['a', 'b'], deep: { list: [{ id: 'one', needs: ['x', 'y'] }, { id: 'two' }, 'plain text'] }
  })
  assert.deepEqual(parseYamlSubset(''), {})
})

test('a line it cannot read is an error that names the line', () => {
  for (const [text, line] of [
    ['a: 1\nnonsense\nb: 2', 2], ['a: 1\n  b: 2', 2], ['a:\n    b: 1\n  c: 2', 3], ['a: |\n  text', 1], ['a: &x 1', 1], ['a: [1, 2', 1], ['a: {b: 1', 1],
    ['a: 1\na: 2', 2], ['a:\n\tb: 1', 2], ['a: "open', 1], ['- a\nb: 1', 2], ['a:\n  - x\n  b: 1', 3], ['a: [1]]', 1], ['a:\n  b: { x: 30s y: 0 }', 2], ['a: b: c', 1], ['a:\n  __proto__: 1', 2]
  ]) assert.throws(() => parseYamlSubset(text), new RegExp(`YAML line ${line}:`), text)
})

test('block-list needs are honoured in the cascade plan', () => {
  const plan = (needs) => planProactiveCascade(`nodes:\n  - id: publish\n    kind: deterministic\n    needs:${needs}\n  - id: build # first\n    kind: agentic\n`)
  for (const needs of ['\n      - build', '\n    - build', ' [build]', ' build', ' ["build"] # yes']) assert.deepEqual(plan(needs).waves, [['build'], ['publish']], needs)
  assert.deepEqual(plan('\n      - ghost'), { ok: false, code: 'MISSING_DEP', ids: ['publish', 'ghost'] })
  assert.equal(plan('\n      - publish').code, 'CYCLE')
  const broken = plan('\n      build')
  assert.deepEqual([broken.code, /line 5/.test(broken.error)], ['INVALID_SCHEMA', true])
})

test('a loop header with a trailing comment starts its own loop', () => {
  const { loops } = parseOuterLoopsYaml('loops:\n  hourly:\n    intervalSec: 3600\n  nightly: # at night\n    intervalSec: 86400\n    nodes:\n      - id: a\n        kind: gate\n')
  assert.deepEqual([loops.hourly.intervalSec, loops.nightly.intervalSec, loops.nightly.nodes.length], [3600, 86400, 1])
  for (const bad of ['- a', 'loops:\n  x: 1', 'loops:\n  x:\n    nodes:\n      - a']) assert.throws(() => parseOuterLoopsYaml(bad), bad)
})

test('finished milestones are not delayed by a new proposal, and unfinished ones still are', () => {
  const roadmap = [
    { id: 'DONE', title: 'Shipped', priority: 'P1', effortDays: 2, status: 'concluida', criticality: 'critical', deadline: '2026-01-01' },
    { id: 'NEXT', title: 'Next', priority: 'P1', effortDays: 2, status: 'pronta', dependsOn: ['DONE'] }
  ]
  const res = assessRoadmapImpact({ id: 'NEW', title: 'New', priority: 'P0', effortDays: 1 }, roadmap, { now: Date.parse('2026-12-24T00:00:00Z') })
  assert.deepEqual(res.shifted.map((s) => [s.id, s.previousEtaDays, s.newEtaDays]), [['NEXT', 2, 3]])
  assert.deepEqual([res.deadlineRisks, res.pushback], [[], false])
  const low = assessRoadmapImpact({ id: 'NEW', title: 'New', priority: 'P2', effortDays: 1 }, [{ ...roadmap[0], priority: 'P3' }, roadmap[1]])
  assert.deepEqual(low.shifted, [], 'a finished dependency leaves nothing to wait for, whatever its priority')
})
