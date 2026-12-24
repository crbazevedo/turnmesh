import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReviewPrompt, parseReview, triageReview } from '../src/review.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const repro = { code: 'throw new Error("x")' }
const ids = (list) => list.map((f) => f.id)

test('only confirmed evidence reaches the fix list', () => {
  const findings = [
    { id: 'F1', claim: 'confirmed', repro }, { id: 'F2', claim: 'false alarm', repro }, { id: 'F3', claim: 'not run', repro },
    { id: 'F4', claim: 'opinion' }, { id: 'F5', claim: 'criterion', criterionId: 'C1' }, { id: 'F6', claim: 'made up', criterionId: 'C9' },
    { id: 'F7', claim: 'criterion checked', criterionId: 'C1' }
  ]
  const res = triageReview(findings, { criteria: [{ id: 'C1', text: 'x' }], results: { F1: { ran: true, failed: true }, F2: { ran: true, failed: false }, F7: { ran: true, failed: true } } })
  assert.deepEqual([ids(res.fix), ids(res.verify), ids(res.log)], [['F1', 'F7'], ['F3', 'F5'], ['F2', 'F4', 'F6']])
  assert.equal(res.verdict, 'changes')
  assert.equal(triageReview([findings[2]]).verdict, 'pending')
  assert.equal(triageReview([findings[3]]).verdict, 'approve')
  assert.equal(triageReview([]).verdict, 'approve')
})

test('malformed findings are refused', () => {
  assert.throws(() => triageReview([{ id: 'F1' }]), /id and claim/)
  assert.throws(() => triageReview([{ id: 'F1', claim: 'a' }, { id: 'F1', claim: 'b' }]), /duplicate/)
  assert.equal(triageReview([{ id: 'constructor', claim: 'a', repro }]).verdict, 'pending')
})

test('parseReview finds the JSON inside prose and never treats prose as approval', () => {
  assert.deepEqual(parseReview('Sure {ok}:\n```json\n{"findings":[{"id":"F1","claim":"a } b"}]}\n```\nDone {x}.'), [{ id: 'F1', claim: 'a } b' }])
  assert.throws(() => parseReview('Looks good to me. VERDICT: approve'), /no findings array/)
})

test('truncated, ambiguous or malformed replies are refused, not approved', () => {
  assert.throws(() => parseReview('{"findings":[{"id":"F1","claim":"d","example":{"findings":[]}},'), /truncated/)
  assert.throws(() => parseReview('Example: {"findings":[]}\nActual: {"findings":[{"id":"F1","claim":"d"}]}'), /ambiguous/)
  assert.throws(() => parseReview('Example: {"findings":[]}\nActual: {"findings":[oops]}'), /ambiguous/)
  assert.throws(() => parseReview('{"review":{"findings":[]}}'), /no findings array/)
})

test('a check without a recorded outcome stays pending', () => {
  const findings = [{ id: 'F1', claim: 'a', repro }, { id: 'F2', claim: 'b', criterionId: 'C1' }]
  const res = triageReview(findings, { criteria: [{ id: 'C1', text: 'x' }], results: { F1: { ran: true }, F2: { ran: true, failed: 'no' } } })
  assert.deepEqual([ids(res.verify), res.verdict], [['F1', 'F2'], 'pending'])
})

test('prompt carries the criteria, and the CLI exit code separates pending from unreadable', () => {
  assert.match(buildReviewPrompt({ title: 'T', criteria: [{ id: 'C1', text: 'keeps order' }], material: 'code' }), /C1: keeps order/)
  const dir = mkdtempSync(join(tmpdir(), 'tm-review-'))
  try {
    const run = (text) => {
      writeFileSync(join(dir, 'r.txt'), text)
      return spawnSync(process.execPath, [CLI, 'review-triage', join(dir, 'r.txt')], { encoding: 'utf8' }).status
    }
    assert.equal(run('{"findings":[]}'), 0)
    assert.equal(run(JSON.stringify({ findings: [{ id: 'F1', claim: 'a', repro }] })), 1)
    assert.equal(run('all fine'), 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
