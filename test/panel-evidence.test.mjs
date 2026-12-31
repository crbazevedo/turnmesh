import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { beginPublisherBatch, changeTasks, claimCoordinator, handoffCut,
  manageAttempt, publisherProgress, statePaths, withStateLock } from '../src/coordinator.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-')), paths = statePaths(dir)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'codex', { sessionId: 'test' })
  const lock = fn => withStateLock(dir, fn)
  const add = id => changeTasks(dir, { action: 'add', item: { id } }, { token })
  function accept(id) {
    const binding = { taskId: id, epoch: 1, operationId: id, harness: 'worker', slot: id,
      artifact: id, base: 'a'.repeat(40), target: 'ref-' + id, digest: 'c'.repeat(64) }
    for (const action of ['dispatch', 'accept']) manageAttempt(dir, { token, resolve: () => ({
      action, verified: true, binding, evidence: 'ok', commit: 'b'.repeat(40) }) })
  }
  const bytes = () => readdirSync(dir).sort().map(f => [f, readFileSync(join(dir, f))])
  const see = async () => {
    const { readPanelWork } = await import('../src/panel-evidence.mjs')
    const before = bytes()
    const work = readPanelWork(paths, () => ({ known: true }))
    assert.deepEqual(bytes(), before)
    assert.ok(!JSON.stringify(work).includes(token))
    return work
  }
  return { dir, paths, add, accept, token, lock, see }
}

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
  function render(pointers, obligations, ids = ['T']) {
    const stories = ids.map(id => ({ id, title: id, status: 'pronta', dependsOn: id === 'D' ? ['V'] : [] }))
    const roadmap = { projects: [{ id: 'turnmesh' }, { id: 'other' }], stories }
    stream.onmessage({ data: JSON.stringify({ pointers, obligations, roadmap, events: [] }) })
    assert.equal(get('sigText').textContent, 'Live')
  }
  return { run, render, stream, bar: get('nextCycleBar'), drawer: get('drawer') }
}

test('C1 queue advice expires on task updates, project change and stream loss', () => {
  const { run, render, stream, bar, drawer } = screen()
  const open = () => drawer.classList.contains('open') && /Nothing stops/.test(drawer.innerHTML)
  const ready = () => {
    render([])
    assert.match(bar.innerHTML, /Next in the queue/)
    bar.onclick()
    assert.ok(open())
    return bar.onclick
  }
  for (const status of ['em_curso', 'despachada', 'concluida', 'bloqueada', 'aguardando_externo']) {
    const old = ready()
    render([{ id: 'T', status }])
    old()
    assert.ok(!open())
    assert.doesNotMatch(bar.innerHTML, /Next in the queue/)
  }
  ready()
  run("selectCmdProject('other')")
  assert.ok(!open())
  run("selectCmdProject('turnmesh')")
  const staleClick = ready()
  stream.onerror()
  run("selectCmdProject('turnmesh')")
  staleClick()
  assert.ok(!open())
  assert.doesNotMatch(bar.innerHTML, /Next in the queue/)
  ready()
  run("openDrawer('other detail')")
  render([])
  assert.equal(drawer.innerHTML, 'other detail')
  assert.ok(drawer.classList.contains('open'))
})

for (const ids of [['T', 'V'], ['V', 'T']]) test('C2 C3 missing suffix and restoration ' + ids, async t => {
  const { paths, add, accept, see, dir, lock } = fixture(t)
  ids.forEach(add)
  accept(ids[0])
  const prefix = readFileSync(paths.log)
  accept(ids[1])
  const full = readFileSync(paths.log), { checkpoint } = lock(() => beginPublisherBatch(dir, ids))
  const cut = () => lock(() => handoffCut(dir)), progress = () => lock(() => publisherProgress(dir, ids, checkpoint))
  async function intact() {
    assert.deepEqual(cut().openTasks, ids)
    assert.deepEqual(progress().openTasks, ids)
    assert.equal((await see()).obligations.known, true)
  }
  await intact()
  writeFileSync(paths.log, prefix)
  assert.throws(cut, /attempt commit unknown/)
  assert.throws(progress, /attempt commit unknown/)
  const { pointers, obligations } = await see()
  assert.equal(obligations.known, false)
  assert.deepEqual(new Set(obligations.unknownIds), new Set(ids))
  assert.ok(pointers.every(p => p.status === 'concluida' && p.obligation?.known === false))
  const { render, bar } = screen()
  render(pointers, obligations, [...ids, 'D'])
  assert.doesNotMatch(bar.innerHTML, /Next in the queue/)
  writeFileSync(paths.log, full)
  await intact()
})

test('C2 C3 damaged lines preserve supported ordinary completion and forbid receipts', async t => {
  const { paths, add, accept, see, dir, token } = fixture(t)
  add('U')
  changeTasks(dir, { action: 'close', ids: ['U'], note: 'ordinary' }, { token })
  assert.equal((await see()).obligations, undefined)
  add('T')
  accept('T')
  const raw = readFileSync(paths.log)
  writeFileSync(paths.log, '{"type":"task_checked","taskId":"T"}\n', { flag: 'a' })
  assert.equal((await see()).obligations.known, true)
  for (const damage of [Buffer.from([255]), Buffer.from('{')]) {
    writeFileSync(paths.log, Buffer.concat([raw, damage]))
    const { pointers, log, obligations } = await see()
    assert.equal(obligations.known, false)
    assert.equal(pointers[0].obligation, undefined)
    assert.equal(pointers[1].obligation.known, false)
    assert.ok(log.some(e => e.taskId === 'U' && e.type === 'task_completed'))
  }
})

test('C2 a newer dispatch supersedes an ordinary close even during a torn write', async t => {
  const { dir, add, token, paths, see } = fixture(t)
  add('V')
  changeTasks(dir, { action: 'close', ids: ['V'], note: 'ordinary' }, { token })
  const prior = readFileSync(paths.pointers)
  changeTasks(dir, { action: 'start', ids: ['V'], harness: 'worker' }, { token })
  rmSync(paths.pointers)
  assert.deepEqual((await see()).obligations?.unknownIds, ['V'])
  writeFileSync(paths.pointers, prior)
  writeFileSync(paths.log, Buffer.from([255]), { flag: 'a' })
  assert.equal((await see()).pointers[0].obligation?.known, false)
})

test('C2 snapshot contradicts an apparently ordinary prefix', async t => {
  const { add, accept, paths, see } = fixture(t)
  add('T')
  const prefix = readFileSync(paths.log), prior = readFileSync(paths.pointers)
  accept('T')
  writeFileSync(paths.log, prefix)
  writeFileSync(paths.pointers, prior)
  assert.deepEqual((await see()).obligations?.unknownIds, ['T'])
})
