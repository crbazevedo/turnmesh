import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeTasks, claimCoordinator, coordinatorStatus, LeaseError, recordEvents, statePaths, withStateLock } from '../src/coordinator.mjs'
import { appendEvent, inspectEventLog, projectState, readEvents } from '../src/events.mjs'
import { applyIntakeDecision } from '../src/intake.mjs'

const setup = (t, { tasks = true } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-consistency-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'fixture')
  const p = statePaths(dir)
  const change = action => changeTasks(dir, action, { token })
  if (tasks) for (const id of ['A', 'B']) change({ action: 'add', item: { id, status: 'pronta' } })
  return { dir, p, token, change }
}
const start = { action: 'start', ids: ['A'], harness: 'fixture' }
const bytes = f => ['log', 'snapshot', 'pointers', 'availability'].map(k =>
  existsSync(f.p[k]) ? readFileSync(f.p[k]) : null)
function refuses(f, pattern, change = start) {
  const before = bytes(f)
  assert.throws(() => f.change(change), error => {
    assert.match(error.message, pattern)
    assert.ok(!error.message.includes(f.token), 'lease credential disclosed')
    return true
  })
  assert.deepEqual(bytes(f), before, 'refusal changed original state')
  const locks = readdirSync(f.dir).filter(x => /^state\.lock\.\d+$/.test(x))
  assert.equal(locks.length, 1)
  assert.equal(JSON.parse(readFileSync(join(f.dir, locks[0]), 'utf8')), 0)
}
const edit = (path, fn) => {
  const doc = JSON.parse(readFileSync(path, 'utf8'))
  fn(doc)
  writeFileSync(path, JSON.stringify(doc))
}

const handoff = '{ "type": "coordinator_handoff", "from": "claude", "to": "codex", "reason": "quota" }\n'
const intake = applyIntakeDecision({ id: 'P', source: 'fixture' }, [], 'defer').event
for (const line of [handoff, JSON.stringify(intake) + '\n']) {
  test('F1: upgrade a legacy snapshot ending in ' + JSON.parse(line).type, t => {
    const f = setup(t)
    appendFileSync(f.p.log, handoff.replace('codex', 'earlier') + line)
    withStateLock(f.dir, () => recordEvents(f.dir, [])) // metadata-only add in v0.8.1
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(f.p.snapshot)), 'lastSeq'), false)
    appendFileSync(f.p.log, handoff.replace('codex', 'later'))
    edit(f.p.snapshot, d => { d.coordinator.reason = 'altered' })
    refuses(f, /snapshot/)
    edit(f.p.snapshot, d => { d.coordinator.reason = 'quota' })
    f.change(start)
  })
  test('F1: mutations across a snapshot after unnumbered ' + JSON.parse(line).type, t => {
    const f = setup(t, { tasks: false })
    f.change({ action: 'add', item: { id: 'A' } })
    f.change(start)
    appendFileSync(f.p.log, line)
    const original = readFileSync(f.p.log)
    f.change({ action: 'close', ids: ['A'], note: 'done' })
    assert.deepEqual(JSON.parse(readFileSync(f.p.snapshot)), JSON.parse(JSON.stringify(projectState(readEvents(f.p.log)))))
    f.change({ action: 'add', item: { id: 'B' } })
    assert.deepEqual(readFileSync(f.p.log).subarray(0, original.length), original)
    appendFileSync(f.p.log, '{"seq":20,"type":"note"}\n\n' + line)
    f.change({ action: 'add', item: { id: 'B', title: 'rename' } })
    f.change({ ...start, ids: ['B'] })
    assert.ok(readEvents(f.p.log).at(-1).seq > 20)
    f.change({ action: 'block', ids: ['B'], note: 'hold' })
  })
}

for (const patch of [{ harness: null }, { harness: '' }, { status: null }]) {
  test('F2: refuse inconsistent active edit ' + JSON.stringify(patch) + ' before writing', t => {
    const f = setup(t)
    f.change(start)
    refuses(f, /pointers disagree/, { action: 'add', item: { id: 'A', ...patch } })
    f.change({ ...start, ids: ['B'] })
    f.change({ action: 'close', ids: ['A'], note: 'done' })
  })
}

test('actual mutation boundary refuses corrupt logs regardless of action or lease-conflict order', t => {
  for (const [tail, code] of [
    [Buffer.from(handoff + '{"type":"task_status","taskId":"A","status":"bloqueada"}\n'), 'invalid_sequence'],
    [Buffer.from(handoff + '{"type":"coordinator_handoff","seq":null}\n'), 'invalid_sequence'],
    [Buffer.from('{"type":"intake.deferred","seq":0}\n'), 'invalid_sequence'],
    [Buffer.from('{"seq":3,'), 'truncated_tail'],
    [Buffer.from('{"seq":3,\n'), 'malformed_json'],
    [Buffer.concat([Buffer.from('{"seq":3,"type":"note","text":"'), Buffer.from([0xff]), Buffer.from('"}\n')]), 'invalid_utf8'],
    [Buffer.from('{"seq":2,"type":"note"}\n'), 'duplicate_sequence'],
    [Buffer.from('{"seq":1,"type":"note"}\n'), 'out_of_order_sequence']
  ]) {
    const f = setup(t)
    appendFileSync(f.p.log, tail)
    const report = inspectEventLog(f.p.log)
    assert.equal(report.status, 'corrupt')
    assert.ok(report.findings.some(x => x.code === code))
    if (code === 'invalid_utf8') assert.doesNotThrow(() => JSON.parse(tail.toString('utf8')))
    const before = bytes(f)
    assert.throws(() => changeTasks(f.dir, start, { token: 'wrong' }), LeaseError)
    assert.deepEqual(bytes(f), before)
    for (const change of [start, { action: 'add', item: { id: 'C' } },
      { action: 'close', ids: ['A'], note: 'done' }, { action: 'block', ids: ['A'], note: 'wait' },
      { action: 'wait', ids: ['A'], note: 'external' }, { action: 'ready', ids: ['A'] }]) {
      refuses(f, new RegExp('log integrity.*' + code), change)
    }
  }
})

test('snapshot and pointer divergence hold an unrelated mutation without repair', t => {
  const cases = [
    ['missing snapshot', f => rmSync(f.p.snapshot), /snapshot/],
    ['damaged snapshot', f => writeFileSync(f.p.snapshot, '{broken'), /snapshot/],
    ['missing sequence without observation', f => edit(f.p.snapshot, d => { delete d.lastSeq }), /snapshot/],
    ['snapshot wrong prefix', f => edit(f.p.snapshot, d => { d.lastSeq = 99 }), /snapshot/],
    ['snapshot altered task', f => edit(f.p.snapshot, d => { d.tasks[1].status = 'em_curso' }), /snapshot/],
    ['deleted history', f => rmSync(f.p.log), /snapshot/],
    ['stale task projection', f => appendEvent(f.p.log, { type: 'task_dispatched', taskId: 'B', harness: 'fixture' }), /snapshot.*pointers/],
    ['missing managed pointer', f => edit(f.p.pointers, d => { d.items.pop() }), /pointers/],
    ['duplicate pointer', f => edit(f.p.pointers, d => { d.items.push(d.items[1]) }), /pointers/],
    ['pointer status', f => edit(f.p.pointers, d => { d.items[1].status = 'em_curso' }), /pointers/],
    ['pointer active harness', f => {
      f.change({ action: 'start', ids: ['B'], harness: 'fixture' })
      edit(f.p.pointers, d => { d.items[1].harness = 'other' })
    }, /pointers/],
    ['unreplayable record', f => appendEvent(f.p.log, { type: 'task_added' }), /replay/]
  ]
  for (const [name, damage, pattern] of cases) {
    const f = setup(t)
    damage(f)
    refuses(f, pattern)
    t.diagnostic(name + ': refused without repair')
  }
})

test('clean first add, legacy pointer-only foreign tasks, metadata and non-task suffix remain usable', t => {
  const f = setup(t, { tasks: false })
  f.change({ action: 'add', item: { id: 'A', title: 'first' } })
  f.change(start)
  f.change({ action: 'close', ids: ['A'], note: 'evidence' })
  assert.equal(projectState(readEvents(f.p.log)).tasks[0].status, 'concluida')

  const legacy = setup(t, { tasks: false })
  const foreign = { id: 'X', status: 'em_curso', harness: 'other', custom: ['keep'] }
  writeFileSync(legacy.p.pointers, JSON.stringify({ metadata: { keep: true }, items: [
    { id: 'A', status: 'pronta', title: 'A', custom: 'preserve' }, foreign
  ] }))
  legacy.change(start)
  const oldSeq = JSON.parse(readFileSync(legacy.p.snapshot, 'utf8')).lastSeq
  appendEvent(legacy.p.log, { type: 'external_review_requested', reviewer: 'fixture' })
  assert.equal(JSON.parse(readFileSync(legacy.p.snapshot, 'utf8')).lastSeq, oldSeq)
  legacy.change({ action: 'add', item: { id: 'A', title: 'renamed' } })
  legacy.change({ action: 'block', ids: ['A'], note: 'hold' })
  legacy.change({ action: 'ready', ids: ['A'], harness: 'fixture' })
  legacy.change(start)
  legacy.change({ action: 'close', ids: ['A'], note: 'done' })
  const pointers = JSON.parse(readFileSync(legacy.p.pointers, 'utf8'))
  assert.deepEqual(pointers.metadata, { keep: true })
  assert.equal(pointers.items[0].custom, 'preserve')
  assert.equal(pointers.items[0].title, 'renamed')
  assert.deepEqual(pointers.items[1], foreign)
  assert.deepEqual(coordinatorStatus(legacy.dir).foreign, ['X'])
  assert.equal(inspectEventLog(legacy.p.log).status, 'clean')
})
