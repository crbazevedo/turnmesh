import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReader, writeSample } from '../src/panel.mjs'
import { writeJsonAtomic } from '../src/atomic.mjs'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

function page() {
  const elements = new Map(), noop = () => {}
  function element() {
    const classes = new Set()
    return { style: {}, dataset: {}, children: [], classList: { add: k => classes.add(k), remove: k => classes.delete(k),
      contains: k => classes.has(k), toggle: noop }, addEventListener: noop, getContext: () => ({ setTransform: noop }),
      querySelectorAll: () => [], querySelector: element, appendChild: noop, insertBefore: noop }
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element())
    return elements.get(id)
  }
  const document = { getElementById: get, createElement: element, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop }
  let stream
  class EventSource {
    constructor() { stream = this }
    addEventListener() {}
    close() {}
  }
  const ctx = vm.createContext({ document, EventSource, performance, addEventListener: noop, requestAnimationFrame: noop,
    innerWidth: 1400, innerHeight: 900, setInterval: noop, setTimeout: noop, clearTimeout: noop, fetch: () => new Promise(noop) })
  ctx.window = ctx
  const run = code => vm.runInContext(code, ctx, { timeout: 2000 })
  run(readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8').split('<script>')[1].split('</script>')[0])
  return { get, run, send(frame) {
    stream.onmessage({ data: JSON.stringify(frame) })
    assert.equal(get('sigText').textContent, 'Live')
  }, disconnect: () => stream.onerror() }
}


const story = (id, status = 'pronta', dependsOn = []) => ({ id, status, dependsOn, title: 'Plan ' + id, milestoneId: 'm' })
const task = (id, status, harness = 'codex') => ({ id, status, harness, title: 'Task ' + id })
const frame = (stories, pointers = []) => ({ roadmap: { projects: [{ id: 'turnmesh', name: 'Core' }],
  milestones: [{ id: 'm', title: 'M' }], stories }, pointers, events: [] })
const states = ui => JSON.parse(ui.run('JSON.stringify(Object.fromEntries(liveStories().map(x=>[x.id,x.state])))'))
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-views-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, roadmapFile: join(dir, 'roadmap.json') }
}

test('C1 graph, distinct filters and live state take precedence over planned readiness', () => {
  const ui = page()
  const doc = [story('B', 'backlog'), story('X', 'bloqueada'), story('A'), story('W'), story('R'), story('D', 'concluida'),
    story('Q', 'pronta', ['D']), story('M', 'pronta', ['absent']), story('C', 'pronta', ['C']), story('Z', 'arquivada')]
  const live = [task('B', 'pronta'), task('A', 'despachada'), task('W', 'aguardando_externo'), task('R', 'revisao')]
  ui.send(frame(doc, live))
  assert.deepEqual(states(ui), { B:'backlog', X:'blocked', A:'active', W:'waiting', R:'active',
    D:'done', Q:'ready', M:'waiting', C:'waiting' })
  assert.match(ui.get('hudSub').textContent, /1 ready/)
  assert.match(ui.get('nextCycleBar').innerHTML, /Next in the queue.*Q · Plan Q/)
  for (const [key, ids] of [['blocked','X'], ['backlog','B'], ['waiting','W,M,C']])
    assert.equal(ui.run("RM.filter='"+key+"';liveStories().filter(matchesRm).map(x=>x.id).join(',')"), ids)
  for (const status of ['pronta','falhou','bloqueada','despachada','revisao','aguardando_externo']) {
    ui.send(frame(doc, [...live, task('D',status)]))
    assert.equal(states(ui).Q, 'waiting')
    assert.doesNotMatch(ui.get('nextCycleBar').innerHTML, /Next in the queue/)
  }
  ui.send({ ...frame(doc, live), obligations:{ unknownIds:['D'] } })
  assert.equal(states(ui).Q, 'waiting')
})

test('C1 C3 fresh reader and subsequent committed changes agree with command and counts', t => {
  const opts = fixture(t), reader = createReader(opts), ui = page()
  function check(base, status, ids) {
    const stories = [story('D',base), story('Q','pronta',['D'])]
    writeJsonAtomic(opts.roadmapFile, frame(stories).roadmap)
    writeJsonAtomic(join(opts.dir,'pointers.json'), { items:status ? [task('D',status)] : [] })
    const snapshot = reader.state()
    ui.send(snapshot)
    assert.deepEqual(snapshot.outer.readyIds, ids)
    assert.deepEqual(Object.keys(states(ui)).filter(id=>states(ui)[id]==='ready'),ids)
    assert.equal(/Next in the queue/.test(ui.get('nextCycleBar').innerHTML), ids.length > 0)
  }
  check('backlog', null, [])
  check('pronta', 'concluida', ['Q'])
  check('concluida', 'em_curso', [])
  check('concluida', null, ['Q'])
})

test('C2 C3 title, zoom, modal, task and story drawers follow stable IDs and retire on removal', () => {
  const { send, run, get } = page()
  const p = task('T','em_curso'), s = story('T')
  send(frame([s],[p]))
  run("triggerZoom(2,'codex',STATE.pointers[0]);openTaskModal(FOCUS_TASK);openTask('T')")
  send(frame([s],[task('U','pronta'), { ...p, title:'renamed', status:'aguardando_externo', harness:'claude' }]))
  for (const id of ['taskModal','drawer','lanesGrid']) assert.match(get(id).innerHTML,/renamed/)
  assert.equal(run('FOCUS_TASK.title'), 'renamed')
  assert.equal(run('FOCUS_HARNESS'), 'claude')
  assert.match(get('taskModal').innerHTML, /Waiting/)
  run("openStory('T')")
  send(frame([{ ...s, title:'new plan', status:'bloqueada' }]))
  assert.match(get('drawer').innerHTML,/Blocked[\s\S]*new plan/)
  assert.equal(run('FOCUS_TASK'),null)
  assert.equal(get('taskModalBg').classList.contains('open'),false)
  send(frame([]))
  assert.equal(get('drawer').classList.contains('open'),false)
})

test('C2 external monitor and filters include waiting, changing harnesses and escaped names', () => {
  const { run, get, send } = page()
  const w = { ...task('W','aguardando_externo'), externalDep:{ kind:'github_ci',target:'first' } }
  const others = [task('B','bloqueada','<new>'),task('F','falhou','local')]
  send(frame([], [w,...others]))
  assert.match(get('filterStrip').innerHTML, /codex/)
  assert.match(get('filterStrip').innerHTML, /&lt;new&gt;/)
  assert.doesNotMatch(get('filterStrip').innerHTML, /<new>/)
  run("setFilter('codex');triggerZoom(1,'codex')")
  assert.equal((get('lanesGrid').innerHTML.match(/Task W/g)||[]).length,1)
  assert.match(get('lanesGrid').innerHTML,/Waiting[\s\S]*Task W/)
  assert.doesNotMatch(get('lanesGrid').innerHTML,/Task B/)
  assert.ok(run("buildScene(0).nodes.some(n=>n.task?.id==='W')"))
  run('openExternalMonitorDrawer({pointer:STATE.pointers[0],ext:STATE.pointers[0].externalDep})')
  send(frame([], [{ ...w, externalDep:{...w.externalDep,target:'second'} },...others]))
  assert.match(get('drawer').innerHTML,/second/)
  send(frame([],others))
  assert.equal(get('drawer').classList.contains('open'),false)
  assert.match(get('lanesGrid').innerHTML,/Task B/)
})

test('C3 real sample preserves counts and withdraws stale zoom and queue advice', t => {
  const opts = fixture(t), ui = page()
  writeSample(opts.dir)
  const sample = createReader({...opts,sample:true}).state()
  ui.send(sample)
  assert.deepEqual(states(ui), {'SHOP-1':'done','SHOP-2':'active','SHOP-3':'active','SHOP-4':'waiting',
    'API-1':'done','API-2':'active','API-3':'waiting'})
  assert.match(ui.get('hudSub').textContent,/0 ready/)
  ui.run('triggerZoom(2,STATE.pointers[0].harness,STATE.pointers[0])')
  ui.disconnect()
  assert.equal(ui.run('FOCUS_TASK'),null)
  ui.send(sample)
  assert.equal(ui.get('sigText').textContent,'Live')
})

import { changeTasks } from '../src/coordinator.mjs'
test('C1 implicit queued pointer cannot imply completion', t => {
  const opts = fixture(t), ui = page()
  const doc = frame([story('D','concluida'), story('Q','pronta',['D'])])
  writeJsonAtomic(opts.roadmapFile, doc.roadmap)
  changeTasks(opts.dir, {action:'add',item:{id:'D',title:'Queued'}})
  const view = createReader(opts).state()
  ui.send(view)
  assert.deepEqual(view.outer.readyIds, [])
  assert.equal(states(ui).Q, 'waiting')
  assert.doesNotMatch(ui.get('nextCycleBar').innerHTML, /Next in the queue/)
  assert.match(ui.get('lanesGrid').innerHTML, /Waiting[\s\S]*Queued/)
})
test('C1 project inferred from workstream without declared projects', () => {
  const ui = page()
  ui.send({ ...frame([]), roadmap:{ workstreams:[{id:'w',project:'app'}], stories:[{...story('Q'),workstreamId:'w'}] } })
  assert.match(ui.get('nextCycleBar').innerHTML, /Next in the queue.*Plan Q/)
})
test('C1 review is active in Command', () => {
  const ui = page()
  ui.send(frame([story('R')],[task('R','revisao')]))
  assert.match(ui.get('cyclePhaseLabel').textContent, /Review/)
})

test('C2 changes to CLI wait labels and links refresh the existing drawer', t => {
  const opts = fixture(t), ui = page(), reader = createReader(opts)
  changeTasks(opts.dir, {action:'add',item:{id:'W',title:'Queued'}})
  for (const note of ['first','second','third']) {
    const link = note === 'third' ? 'file:///invalid' : 'https://example.org/' + note
    changeTasks(opts.dir, {action:'wait',ids:['W'],note,link})
    ui.send(reader.state())
    if (note === 'first') ui.run('openExternalMonitorDrawer({pointer:STATE.pointers[0]})')
    const html = ui.get('drawer').innerHTML
    assert.ok(html.includes(note))
    assert.equal(html.includes('href="'+link+'"'),note !== 'third')
  }
})
