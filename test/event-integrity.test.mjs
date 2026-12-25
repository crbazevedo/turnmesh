import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as events from '../src/events.mjs'

const fixture = (t, content) => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-integrity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'events.jsonl')
  if (content !== undefined) writeFileSync(path, content)
  return { dir, path }
}
const record = (seq, extra = {}) => JSON.stringify({ seq, type: 'future_event', ...extra })
const inspect = path => events.inspectEventLog(path)
const finding = (code, line, extra = {}) => ({ code, line, ...extra })

test('integrity distinguishes missing and empty logs without creating or writing them', t => {
  const { path } = fixture(t)
  assert.deepEqual(inspect(path), { status: 'missing', ok: false, records: null, findings: [] })
  assert.equal(existsSync(path), false)
  for (const content of ['', '\n\r\n \t\n']) {
    writeFileSync(path, content)
    assert.deepEqual(inspect(path), { status: 'empty', ok: true, records: 0, findings: [] })
    assert.equal(readFileSync(path, 'utf8'), content)
  }
})

test('integrity accepts clean CRLF, gaps, future types, Unicode and a complete final record without LF', t => {
  const content = record(1, { message: 'a\u00e7\u00e3o' }) + '\r\n\r\n' + record(4)
  const { path } = fixture(t, content)
  assert.deepEqual(inspect(path), { status: 'clean', ok: true, records: 2, findings: [] })
  assert.equal(readFileSync(path, 'utf8'), content)
})

test('integrity locates malformed middle and possible torn tail without echoing content', t => {
  const content = record(1) + '\n\n{"private":"DO_NOT_ECHO"\n' + record(3) + '\n{"seq":4,"ty'
  const { path } = fixture(t, content)
  const report = { status: 'corrupt', ok: false, records: 4, findings: [
    finding('malformed_json', 3), finding('truncated_tail', 5)
  ] }
  assert.deepEqual(inspect(path), report)
  assert.deepEqual(inspect(path), report)
  assert.equal(readFileSync(path, 'utf8'), content)
  assert.ok(!JSON.stringify(report).includes('DO_NOT_ECHO'))
})

test('integrity distinguishes structural and sequence faults in physical line order', t => {
  const lines = [
    record(2), 'null', '[]', '42', '"string"', '{}',
    record(4, { type: ' ' }), record(2), record(3),
    record(4), record(3), record(3), record(0),
    record('6'), record(1.5), record(-1), record(Number.MAX_SAFE_INTEGER + 1),
    record(5, { type: 8 })
  ]
  const { path } = fixture(t, lines.join('\n') + '\n')
  assert.deepEqual(inspect(path), { status: 'corrupt', ok: false, records: 18, findings: [
    ...[2, 3, 4, 5].map(line => finding('invalid_record', line)),
    finding('invalid_type', 6), finding('invalid_sequence', 6),
    finding('invalid_type', 7),
    finding('duplicate_sequence', 8, { seq: 2, firstLine: 1 }),
    finding('out_of_order_sequence', 8, { seq: 2, previousSeq: 4 }),
    finding('duplicate_sequence', 10, { seq: 4, firstLine: 7 }),
    finding('duplicate_sequence', 11, { seq: 3, firstLine: 9 }),
    finding('out_of_order_sequence', 11, { seq: 3, previousSeq: 4 }),
    finding('duplicate_sequence', 12, { seq: 3, firstLine: 9 }),
    ...[13, 14, 15, 16, 17].map(line => finding('invalid_sequence', line)),
    finding('invalid_type', 18)
  ] })
  assert.equal(readFileSync(path, 'utf8'), lines.join('\n') + '\n')
})

test('integrity reports invalid UTF-8 rather than accepting replacement characters', t => {
  const content = Buffer.concat([
    Buffer.from(record(1) + '\n{"seq":2,"type":"'),
    Buffer.from([0xc3, 0x28]), Buffer.from('"}\n' + record(3))
  ])
  const { path } = fixture(t, content)
  assert.deepEqual(inspect(path), { status: 'corrupt', ok: false, records: 3, findings: [finding('invalid_utf8', 2)] })
  assert.deepEqual(readFileSync(path), content)
})

test('integrity does not misreport a directory or other read error as an empty log', t => {
  const { dir } = fixture(t)
  assert.throws(() => inspect(dir), { code: 'EISDIR' })
})

test('legacy replay still skips broken JSON and append still preserves a torn tail', t => {
  const added = { seq: 1, type: 'task_added', task: { id: 'x' } }
  const completed = { seq: 3, type: 'task_completed', taskId: 'x' }
  const content = JSON.stringify(added) + '\n{"seq":2,\n' + JSON.stringify(completed) + '\n{"seq":4,'
  const { path } = fixture(t, content)
  assert.deepEqual(events.readEvents(path), [added, completed])
  assert.deepEqual(events.readEvents(path, { upToSeq: 2 }), [added])
  assert.equal(events.projectState(events.readEvents(path)).tasks[0].status, 'concluida')
  assert.equal(events.appendEvent(path, { type: 'future_event' }).seq, 5)
  assert.ok(readFileSync(path, 'utf8').startsWith(content + '\n'))
  assert.deepEqual(events.readEvents(path).map(e => e.seq), [1, 3, 5])
})
