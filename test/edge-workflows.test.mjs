import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadOuterLoopFsms, parseOuterLoopsYaml, planProactiveCascade } from '../src/workflow-loader.mjs'
import { parseYamlSubset } from '../src/yaml-subset.mjs'

test('loadOuterLoopFsms refuses a file without loops, with an invalid loop or missing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-wf-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'w.yaml')
  writeFileSync(file, 'version: 1\n')
  assert.throws(() => loadOuterLoopFsms(file), /No outer loops found/)
  writeFileSync(file, 'loops:\n  empty:\n')
  assert.throws(() => loadOuterLoopFsms(file), /Invalid outer-loop FSM "empty"/)
  assert.throws(() => loadOuterLoopFsms(join(dir, 'none.yaml')), { code: 'ENOENT' })
})

test('parseOuterLoopsYaml fills the defaults of an empty loop and of an empty file', () => {
  assert.deepEqual(parseOuterLoopsYaml('').loops, {})
  assert.deepEqual(parseOuterLoopsYaml('loops:\n  a:\n').loops.a, { id: 'a', intervalSec: 0, initial: null, nodes: [] })
})

test('planProactiveCascade reports each kind of bad input with a code', () => {
  const code = (text) => planProactiveCascade(text).code
  for (const text of ['', 'nodes: []', '- a', 'nodes:\n  - kind: agentic\n', 'nodes:\n  - id: a\n    kind: other\n', 'nodes:\n  - id: a\n    kind: agentic\n    needs: [null]\n']) assert.equal(code(text), 'INVALID_SCHEMA', text)
  assert.equal(code('nodes:\n  - id: a\n    kind: agentic\n  - id: a\n    kind: agentic\n'), 'DUPLICATE_ID')
  assert.equal(code('nodes:\n  - id: a\n    kind: agentic\n    needs: a\n'), 'CYCLE')
  assert.match(planProactiveCascade('a: [').error, /YAML line 1/)
})

test('planProactiveCascade groups independent nodes into one wave in declared order', () => {
  const r = planProactiveCascade('nodes:\n  - id: c\n    kind: agentic\n    needs: [b, a]\n  - id: b\n    kind: agentic\n  - id: a\n    kind: agentic\n')
  assert.deepEqual([r.waves, r.order], [[['b', 'a'], ['c']], ['b', 'a', 'c']])
})

test('parseYamlSubset refuses what it cannot keep, naming the line', () => {
  for (const [text, line] of [['a: 1\na: 2', 2], ['__proto__: 1', 1], ['a:\n\tb: 1', 2], ['a: [1]]', 1], ['a: {b}', 1], ['a: 1\n    b: 2', 2], ['  a: 1\nb: 2', 2], ['a: |', 1]]) {
    assert.throws(() => parseYamlSubset(text), new RegExp(`YAML line ${line}:`), JSON.stringify(text))
  }
})

test('parseYamlSubset keeps empty input, quoted hashes and Windows line ends', () => {
  for (const empty of [undefined, null, '', '\n# only\n']) assert.deepEqual(parseYamlSubset(empty), {})
  assert.deepEqual(parseYamlSubset('a: "x # y"\r\nb: -3\r\nc: ~\r\nd: []\r\ne: {}\r\n'), { a: 'x # y', b: -3, c: null, d: [], e: {} })
})
