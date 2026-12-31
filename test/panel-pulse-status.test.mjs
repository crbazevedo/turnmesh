import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { readPanelWork } from '../src/panel-evidence.mjs'
import { beginPublisherBatch, changeTasks, claimCoordinator, handoffCut,
  manageAttempt, publisherProgress, statePaths, withStateLock } from '../src/coordinator.mjs'

function screen() {
  const elements = new Map(), noop = () => {}
  function element() {
    const classes = new Set()
    return { style: {}, dataset: {}, children: [], insertBefore: noop, appendChild: noop, querySelectorAll: () => [],
      addEventListener: noop, getContext: () => ({ setTransform: noop }),
      classList: { toggle: noop, contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) } }
  }
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id) }
  let stream
  const document = { getElementById: get, createElement: element, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop }
  const ctx = vm.createContext({ document, performance, innerWidth: 1400, innerHeight: 900, requestAnimationFrame: noop,
    addEventListener: noop, clearTimeout: noop, setTimeout: noop, setInterval: noop,
    EventSource: class { constructor() { stream = this } addEventListener() {} } })
  ctx.window = ctx
  const run = js => vm.runInContext(js, ctx, { timeout: 2000 })
  run(readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8').split('<script>')[1].split('</script>')[0])
  return ({ log, pointers, obligations }) => {
    const data = JSON.stringify({ pointers, obligations, events: log.slice().reverse() })
    stream.onmessage({ data })
    assert.equal(get('sigText').textContent, 'Live')
    return Array.from(get('pulseList').innerHTML.matchAll(/class="p-text">([^<]*)</g), m => m[1])
  }
}

for (const action of ['accept', 'cancel']) test('C1 C3 rejected status after ' + action, t => {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-')), paths = statePaths(dir)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'codex', { sessionId: 'test' })
  const lock = fn => withStateLock(dir, fn)
  changeTasks(dir, { action: 'add', item: { id: 'T' } }, { token })
  if (action === 'cancel') {
    changeTasks(dir, { action: 'add', item: { id: 'U' } }, { token })
    changeTasks(dir, { action: 'close', ids: ['U'], note: 'ordinary' }, { token })
  }
  const binding = { taskId: 'T', epoch: 1, operationId: 'op', harness: 'worker', slot: 's',
    artifact: 'a', base: 'a'.repeat(40), target: 'ref', digest: 'c'.repeat(64) }
  for (const step of ['dispatch', action]) manageAttempt(dir, { token, resolve: () =>
    ({ action: step, verified: true, binding, evidence: 'ok', commit: 'b'.repeat(40) }) })
  const ids = ['T'], cut = () => lock(() => handoffCut(dir))
  const checkpoint = action === 'accept' && lock(() => beginPublisherBatch(dir, ids)).checkpoint
  const progress = () => lock(() => publisherProgress(dir, ids, checkpoint))
  const render = screen(), files = () => readdirSync(dir).sort().map(f => [f, readFileSync(join(dir, f))])
  const pulse = known => {
    const before = files()
    // Stand in for D2 at the #290 boundary. The attempt seal alone misses untagged transitions.
    const work = readPanelWork(paths, (_doc, log) => {
      if (log.some(e => e.taskId === 'T' && e.type === 'task_status' && !e.attemptV1)) throw Error('untracked transition')
      return { known: true }
    })
    assert.equal(work.obligations.known, known)
    const rows = render(work)
    assert.deepEqual(files(), before)
    if (action === 'cancel') assert.ok(rows.includes('Done: U'))
    return rows
  }
  const original = readFileSync(paths.log, 'utf8'), initial = pulse(true)
  assert.deepEqual(cut().openTasks, ids)
  const rows = original.trim().split('\n').map(JSON.parse), last = rows.at(-1)
  if (checkpoint) rows.push({ seq: last.seq + 1, at: last.at, type: 'task_status', taskId: 'T', status: 'concluida' })
  else {
    assert.equal(initial[0], 'Blocked: T')
    last.status = 'concluida'
  }
  writeFileSync(paths.log, rows.map(e => JSON.stringify(e)).join('\n') + '\n')
  assert.throws(cut, /untracked transition|attempt commit unknown/)
  if (checkpoint) assert.throws(progress, /untracked transition/)
  assert.equal(pulse(false)[0], 'Unverified status: T')
  writeFileSync(paths.log, original)
  assert.deepEqual(pulse(true), initial)
  assert.deepEqual(cut().openTasks, ids)
  if (checkpoint) assert.deepEqual(progress().openTasks, ids)
})

test('C1 C2 mixed frames keep ordinary status, order, window and legacy behavior', () => {
  const render = screen(), pointers = [{ id: 'U', status: 'concluida' }]
  const row = taskId => ({ type: 'task_status', taskId, status: 'concluida' })
  const log = [...Array.from({ length: 40 }, () => row('U')), row('T'), { ...row('V'), attemptV1: { taskId: 'V' } }]
  const obligations = { known: false, unknownIds: ['T'] }
  const pulse = render({ pointers, log, obligations })
  assert.equal(pulse.length, 40)
  assert.deepEqual(pulse.slice(0, 3), ['Unverified status: V', 'Unverified status: T', 'Done: U'])
  assert.equal(render({ pointers, log: [row('U')] })[0], 'Done: U')
})
