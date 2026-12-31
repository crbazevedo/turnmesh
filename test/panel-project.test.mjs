import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReader } from '../src/panel.mjs'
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


import { projectRoadmap, validateRoadmap } from '../src/roadmap.mjs'
import { changeTasks } from '../src/coordinator.mjs'

for (const first of ['app','turnmesh']) test('C1 C2 default project with first tab ' + first, t => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-project-')), roadmapFile = join(dir, 'roadmap.json')
  t.after(() => rmSync(dir, { recursive:true,force:true }))
  const projects = [first,first==='app'?'turnmesh':'app'].map(id=>({id,name:id}))
  const doc = { projects, workstreams:[{id:'a',name:'App',project:'app'},{id:'c',name:'Core'}],
    milestones:[{id:'m',title:'M',workstreamId:'c'}],
    stories:[{id:'R',title:'Task',workstreamId:'c',milestoneId:'m',status:'pronta'}] }
  assert.ok(validateRoadmap(doc).ok)
  const expected = projectRoadmap(doc).projects.find(p=>p.total===1).id
  assert.equal(expected,'turnmesh')
  writeJsonAtomic(roadmapFile,doc)
  const ui = page(), reader = createReader({dir,roadmapFile})
  changeTasks(dir,{action:'add',item:{id:'R',title:'Task',harness:'codex'}})
  changeTasks(dir,{action:'start',ids:['R'],harness:'codex'})
  ui.send(reader.state())
  assert.equal(ui.run('liveStories()[0].project'),expected)
  assert.equal(ui.run('projectOfPointer(STATE.pointers[0])'),expected)
  assert.match(ui.get('cyclePhaseLabel').textContent,/turnmesh.*Build/)
  assert.equal(ui.run("projectOfPointer({id:'R',project:'app'})"),'app')
  changeTasks(dir,{action:'close',ids:['R'],note:'complete'})
  ui.send(reader.state())
  assert.equal(ui.run('projectOfPointer(STATE.pointers[0])'),expected)
  assert.match(ui.get('cyclePhaseLabel').textContent,/turnmesh.*no task/)
  doc.workstreams[1].project = 'app'
  writeJsonAtomic(roadmapFile,doc)
  ui.send(reader.state())
  assert.equal(ui.run('projectOfPointer(STATE.pointers[0])'),'app')
})
