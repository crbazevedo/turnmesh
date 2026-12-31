import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { createReader } from '../src/panel.mjs'
import { beginPublisherBatch, changeTasks, claimCoordinator, confirmPublication, handoffCut,
  manageAttempt, publisherProgress, recordEvents, statePaths, withStateLock } from '../src/coordinator.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'panel-debt-')), paths = statePaths(dir)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'codex', { sessionId: 'a' })
  const lock = fn => withStateLock(dir, fn)
  const add = id => changeTasks(dir, { action: 'add', item: { id, title: id } }, { token })
  add('T')
  const state = () => createReader({ dir, roadmapFile: join(dir, 'roadmap.json') }).state()
  const commit = 'b'.repeat(40)
  const request = (action, epoch = 1, operationId = 'op') => ({ action, verified: true, commit,
    evidence: 'checked', disposition: 'stopped', proof: 'exit', binding: { taskId: 'T', epoch, operationId,
      harness: 'claude', slot: 's' + epoch, artifact: 'a' + epoch, base: 'a'.repeat(40), target: 'ref', digest: 'c'.repeat(64) } })
  const act = (...args) => manageAttempt(dir, { token, resolve: () => request(...args), compareAndSwap: () => true })
  return { dir, token, paths, lock, add, act, state, request, commit }
}

test('C3 lost response, restart, confirmation and release match the original publisher checkpoint', t => {
  const { dir, token, request, commit, act, lock, state } = fixture(t), ids = ['T']
  act('dispatch')
  act('accept')
  const { checkpoint } = lock(() => beginPublisherBatch(dir, ids))
  const bytes = () => readdirSync(dir).sort().map(f => [f, readFileSync(join(dir, f))])
  function check() {
    const progress = lock(() => publisherProgress(dir, ids, checkpoint))
    const cut = lock(() => handoffCut(dir))
    const before = bytes(), s = state(), o = s.obligations
    assert.deepEqual(bytes(), before)
    assert.equal(s.pointers[0].status, 'concluida')
    assert.equal(o.known, true)
    assert.deepEqual([o.accepted, o.unpublished, o.held], [1, progress.unpublished.length, progress.held.length])
    assert.deepEqual(s.pointers.filter(p => p.obligation.open).map(p => p.id), cut.openTasks)
    assert.deepEqual(cut.openTasks, progress.openTasks)
  }
  check()
  let sends = 0
  assert.throws(() => manageAttempt(dir, { token, resolve: () => request('publish'),
    compareAndSwap() { sends++; throw Error('lost') } }), /lost/)
  check()
  confirmPublication(dir, { token, ids, checkpoint, resolve: () => request('confirmPublication'),
    readReceipt: binding => ({ binding, commit, head: commit, marker: commit, final: 'APPLIED_FINAL', inTransit: false, refused: false }) })
  check()
  act('release')
  check()
  assert.equal(sends, 1)
})

test('C2 replacement, cancellation, late and duplicate results keep distinct reservations beyond Pulse', t => {
  const { act, state, dir, lock } = fixture(t)
  act('dispatch')
  act('cancel')
  assert.equal(state().pointers[0].obligation.quarantined, 1)
  act('dispatch', 2)
  act('dispatch', 3, 'other')
  act('accept', 1)
  for (const action of ['accept', 'publish', 'release', 'accept']) act(action, 3, 'other')
  lock(() => recordEvents(dir, [{ type: 'task_checked', taskId: 'T' }, ...Array.from({ length: 44 }, () => ({ type: 'note' }))]))
  const s = state(), o = s.pointers[0].obligation
  assert.equal(s.events.length, 40)
  assert.deepEqual([o.accepted, o.published, o.held, o.quarantined, o.open], [true, true, 2, 3, true])
  assert.deepEqual(lock(() => handoffCut(dir)).openTasks, ['T'])
  act('release', 2)
  assert.equal(state().obligations.held, 1)
  act('release')
  assert.equal(state().pointers[0].obligation.open, false)
})

test('C2 release first keeps publication open and ordinary tasks stay ordinary', t => {
  const { act, state, dir, token, add } = fixture(t)
  add('U')
  changeTasks(dir, { action: 'close', ids: ['U'], note: 'ordinary' }, { token })
  for (const a of ['dispatch', 'accept', 'release']) act(a)
  const s = state()
  assert.equal(s.pointers[1].obligation, undefined)
  assert.deepEqual([s.obligations.held, s.obligations.unpublished], [0, 1])
  act('publish')
  assert.equal(state().obligations.unpublished, 0)
})

test('C2 C3 conflicting receipts and incomplete evidence cannot imply settlement', t => {
  const { act, lock, dir, state, paths } = fixture(t)
  act('dispatch')
  act('accept')
  const ids = ['T'], { checkpoint } = lock(() => beginPublisherBatch(dir, ids))
  act('publish')
  act('release')
  const raw = readFileSync(paths.log, 'utf8')
  function unknown() {
    assert.throws(() => lock(() => publisherProgress(dir, ids, checkpoint)))
    assert.throws(() => lock(() => handoffCut(dir)))
    const s = state()
    assert.equal(s.obligations.known, false)
    assert.equal(s.pointers[0].obligation.known, false)
    assert.notEqual(s.obligations.held, 0)
  }
  for (const patch of [{ operationId: 'foreign' }, { epoch: 2 }, { slot: 'other' }]) {
    const rows = raw.trim().split('\n').map(JSON.parse)
    Object.assign(rows.at(-1).attemptV1, patch)
    writeFileSync(paths.log, rows.map(e => JSON.stringify(e)).join('\n') + '\n')
    unknown()
  }
  const rows = raw.trim().split('\n').map(JSON.parse), doc = JSON.parse(readFileSync(paths.pointers))
  writeJsonAtomic(paths.pointers, { ...doc, startDigestV1: 'broken' })
  unknown()
  writeJsonAtomic(paths.pointers, doc)
  for (const tail of ['{', '\u00a0', JSON.stringify({ seq: rows.at(-1).seq + 1, type: 'task_status', taskId: 'orphan' })]) {
    writeFileSync(paths.log, raw + tail)
    unknown()
  }
  delete rows[0].seq
  writeFileSync(paths.log, rows.map(e => JSON.stringify(e)).join('\n'))
  unknown()
  writeFileSync(paths.log, raw)
  writeJsonAtomic(paths.snapshot, {})
  unknown()
})

test('C1 actual view transitions keep managed tasks open until the last receipt', t => {
  const { state, act, paths, add, token, dir, request } = fixture(t), elements = new Map(), noop = () => {}
  function element() {
    const classes = new Set()
    return { style: {}, dataset: {}, children: [], insertBefore: noop, appendChild: noop, querySelectorAll: () => [], addEventListener: noop, getContext: () => ({ setTransform: noop }),
      classList: { toggle: noop, contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) } }
  }
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id) }
  const document = { getElementById: get, createElement: element, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop }
  const ctx = vm.createContext({ document, performance, innerWidth: 1400, innerHeight: 900, requestAnimationFrame: noop,
    addEventListener: noop, clearTimeout: noop, setTimeout: noop, setInterval: noop, EventSource: class { addEventListener() {} } })
  ctx.window = ctx
  const run = js => vm.runInContext(js, ctx, { timeout: 2000 })
  run(readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8').split('<script>')[1].split('</script>')[0])
  const render = action => {
    if (action) act(action)
    ctx.input = { ...state(), roadmap: { projects: [{ id: 'turnmesh' }], stories: [{ id: 'T', title: 'T', status: 'pronta' }] } }
    run('renderAll(input)')
  }
  render()
  get('nextCycleBar').onclick()
  assert.match(get('drawer').innerHTML, /Nothing stops/)
  render('dispatch')
  assert.equal(get('drawer').classList.contains('open'), false)
  run("triggerZoom(1, 'claude'); openTaskModal(STATE.pointers[0]); openTask('T')")
  render('accept')
  assert.match(run('buildScene(0).nodes[1].role'), /publication unconfirmed.*1 held/)
  assert.equal(run('liveStories()[0].state'), 'waiting')
  for (const id of ['lanesGrid', 'taskModal', 'drawer']) {
    assert.match(get(id).innerHTML, /accepted/i)
    assert.match(get(id).innerHTML, /publication unconfirmed/i)
    assert.match(get(id).innerHTML, /1 held/i)
  }
  for (const id of ['hudSub', 'pulseHealth']) assert.match(get(id).textContent, /1 unconfirmed/i)
  assert.doesNotMatch(get('nextCycleBar').innerHTML, /Next in the queue/)
  render('publish')
  assert.match(get('taskModal').innerHTML, /publication confirmed/i)
  assert.match(get('drawer').innerHTML, /1 held/i)
  render('release')
  assert.match(get('taskModal').innerHTML, /released/i)
  assert.equal(run('liveStories()[0].state'), 'done')
  add('U')
  changeTasks(dir, { action: 'close', ids: ['U'], note: 'ordinary' }, { token })
  run('inspectNode(buildScene(0).nodes[0])')
  const raw = readFileSync(paths.log)
  writeFileSync(paths.log, Buffer.from([255]), { flag: 'a' })
  render()
  assert.doesNotMatch(get('drawer').innerHTML, /1 done/)
  assert.equal(state().pointers[1].obligation, undefined)
  writeFileSync(paths.log, raw)
  add('V')
  const prefix = readFileSync(paths.log)
  for (const action of ['dispatch', 'accept']) {
    const r = request(action, 1, 'other')
    Object.assign(r.binding, { taskId: 'V', slot: 'v', artifact: 'v', target: 'ref-v' })
    manageAttempt(dir, { token, resolve: () => r })
  }
  const full = readFileSync(paths.log)
  const stories = ['T','U','V','D'].map(id => ({ id, status: 'pronta', dependsOn: id === 'D' ? ['V'] : [] }))
  const refresh = () => {
    ctx.input = { ...state(), roadmap: { projects: [{ id: 'turnmesh' }], stories } }
    run('renderAll(input)')
  }
  refresh()
  run("openTaskModal(STATE.pointers[2]); openTask('V')")
  writeFileSync(paths.log, prefix)
  refresh()
  assert.equal(run('liveStories().map(x => x.state).join()'), 'waiting,done,waiting,waiting')
  assert.doesNotMatch(get('nextCycleBar').innerHTML, /Next in the queue/)
  for (const id of ['taskModal', 'drawer', 'lanesGrid', 'hudSub', 'pulseHealth'])
    assert.match(get(id).textContent || get(id).innerHTML, /unknown/i)
  writeFileSync(paths.log, full)
  refresh()
  assert.match(get('taskModal').innerHTML, /publication unconfirmed/i)
  run("openTaskModal(STATE.pointers[0]); triggerZoom(2, 'claude', STATE.pointers[0])")
  const doc = JSON.parse(readFileSync(paths.pointers))
  writeJsonAtomic(paths.pointers, { ...doc, items: doc.items.slice(1) })
  ctx.input = { ...state(), roadmap: { stories: [{ id: 'T', status: 'concluida' }, { id: 'U' }] } }
  run('renderAll(input)')
  assert.equal(run('liveStories().map(x => x.state).join()'), 'waiting,done')
  assert.match(get('pulseList').innerHTML, /Done: U/)
  run('openTaskModal(buildScene(0).nodes[0].task)')
  assert.equal(get('taskModalBg').classList.contains('open'), false)
})
