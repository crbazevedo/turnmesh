import test from 'node:test'
import { mkdtempSync, rmSync, mkdirSync, realpathSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReader } from '../src/panel.mjs'
import { writeJsonAtomic } from '../src/atomic.mjs'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { changeTasks, claimCoordinator, currentLease } from '../src/coordinator.mjs'
import { localAuthority } from '../src/local-authority.mjs'
import { execFileSync } from 'node:child_process'
import { OUTER_LOOP_FSMS } from '../src/loop-fsm.mjs'

function page() {
  const elements = new Map(), noop = () => {}
  function element() {
    const classes = new Set()
    return { style: {}, dataset: {}, children: [], classList: { add: k => classes.add(k), remove: k => classes.delete(k),
      contains: k => classes.has(k), toggle: noop }, addEventListener: noop, getContext: () => ({ setTransform: noop }),
      querySelectorAll: () => [], querySelector: element, appendChild: noop, insertBefore: noop }
  }
  const get = id => elements.get(id) || elements.set(id,element()).get(id)
  const document = { getElementById: get, createElement: element, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop }
  const stream = { addEventListener: noop, close: noop }
  function EventSource() { return stream }
  const ctx = vm.createContext({ document, EventSource, performance, addEventListener: noop, requestAnimationFrame: noop,
    innerWidth: 1400, innerHeight: 900, setInterval: (fn,ms)=>{ if(ms===1000) ctx.refresh=fn }, setTimeout: noop, clearTimeout: noop, fetch: () => new Promise(noop) })
  ctx.window = ctx
  const run = code => vm.runInContext(code, ctx, { timeout: 2000 })
  run(readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8').split('<script>')[1].split('</script>')[0])
  return { get, run, send(frame) {
    stream.onmessage({ data: JSON.stringify(frame) })
    assert.equal(get('sigText').textContent, 'Live')
  }, disconnect: () => stream.onerror() }
}

const start = Date.parse('2026-12-31T10:00:00Z')
function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tm-activity-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root,'publisher'), source = join(root,'observer')
  for (const path of [dir,source]) mkdirSync(path)
  let at = start
  const observer = {dir:source,project:'shop',run:'trial',from:'codex',to:'claude'}
  const file = join(source,'observation.json')
  const options = {dir,observer,now:()=>at,roadmapFile:join(root,'plan.json')}
  writeJsonAtomic(options.roadmapFile,{projects:[{id:'shop',name:'Shop'}],stories:[{id:'Q',status:'pronta'}]})
  const send = (activity, watcher='watching') => writeJsonAtomic(file,
    { ...observer,dir:undefined,source,publisher:dir,at,watcher,handoff:null,activity })
  const ui=page(), reader=createReader(options)
  const show = (s=reader.state()) => {
    ui.run('Date.now = () => '+at)
    ui.send(s)
    ui.run('renderLoops()')
    return ui.get('lpBody').innerHTML
  }
  return {dir,file,options,send,ui,reader,show,tick(ms) { at+=ms }}
}
const observed = {from:'stopped',to:'running',tick:{by:'to',at:start-4000},reflection:start-3000,reporting:start-2000}
const loop = (s,id) => s.outer.loops.find(x=>x.id===id)

test('C1 separate task inferences from session stops and recorded answers', t => {
  const f=setup(t)
  changeTasks(f.dir,{action:'add',item:{id:'T',title:'Build',project:'shop'}})
  changeTasks(f.dir,{action:'start',ids:['T'],harness:'codex'})
  const row={question:'next_story',asked_by:'operator',at:new Date(start).toISOString(),ok:true,answer:'Q'}
  writeFileSync(join(f.dir,'decisions.jsonl'),[row,{...row,project:'shop'},{...row,project:'other'}].map(x=>JSON.stringify(x)).join('\n'))
  f.send(observed)
  const html=f.show()
  assert.match(html,/codex.*stopped.*claude.*running/i)
  f.ui.run('renderSubagentsDrawer()')
  assert.match(f.ui.get('drawer').innerHTML,/task.*codex.*stopped/is)
  const rows=JSON.parse(f.ui.run("JSON.stringify(realDecisionsFor('shop'))"))
  assert.deepEqual(rows.map(r=>r.source).sort(),['decisions.jsonl','task'])
  assert.match(rows.find(r=>r.source==='decisions.jsonl').text,/next.story.*Q/i)
  assert.match(f.ui.run("makeDecisionRow(realDecisionsFor('shop').find(d=>d.source==='task'),false).innerHTML"),/inferred/i)
  assert.match(f.ui.get('hudSub').textContent,/active task/)
})

test('C2 all configured loops show timing evidence without promoting unrelated events', t => {
  const f=setup(t), when=min=>new Date(start-min*60000).toISOString()
  writeFileSync(join(f.dir,'events.jsonl'),[{type:'discovery_run',loop:'bug_hunt',at:when(360)},
    {type:'task_checked',at:when(0)}].map((e,i)=>JSON.stringify({...e,seq:i+1})).join('\n')+'\n')
  writeFileSync(join(f.dir,'backlog-samples.jsonl'),JSON.stringify({at:when(0)})+'\n')
  const s=f.reader.state()
  assert.deepEqual(s.outer.loops.map(l=>l.id).sort(),Object.keys(OUTER_LOOP_FSMS).sort())
  assert.equal(loop(s,'bug_hunt').state,'offline')
  assert.equal(loop(s,'job_shop').state,'no_record')
  assert.equal(loop(s,'reporting').state,'no_record')
  assert.ok(s.outer.loops.every(l=>l.source && !l.aliveAt))
  assert.match(f.show(s),/tick.*unknown.*watcher.*missing/is)
  f.send(observed)
  const fresh=f.reader.state(), html=f.show(fresh)
  for (const id of ['self_reflection','reporting']) {
    assert.equal(loop(fresh,id).source,'host')
    assert.equal(loop(fresh,id).state,'on_time')
  }
  assert.match(html,/tick.*claude.*4 s.*watcher.*watching/is)
  assert.match(html,/reflection/i)
  writeJsonAtomic(f.options.roadmapFile,{stories:[]})
  assert.equal(loop(f.reader.state(),'job_shop').state,'holding')
})

test('C3 stale snapshots withdraw process and loop evidence, even when the stream is open', t => {
  const f=setup(t)
  f.send(observed)
  assert.equal(f.reader.state().observer.status,'fresh')
  f.show()
  f.ui.run('Date.now = () => '+(start+10001)+';renderLoops()')
  assert.doesNotMatch(f.ui.get('lpBody').innerHTML,/claude.*running|watcher.*watching/is)
  assert.equal(f.ui.run("loopsNow().find(l=>l.id==='reporting').state"),'no_record')
  f.tick(10001)
  assert.equal(f.reader.state().observer.status,'stale')
  f.send({...observed,to:'isolated'},'silent')
  assert.match(f.show(createReader(f.options).state()),/claude.*isolated/is)
  f.ui.disconnect()
  f.ui.run('renderLoops()')
  assert.doesNotMatch(f.ui.get('lpBody').innerHTML,/claude.*isolated/is)
  unlinkSync(f.file)
  assert.equal(loop(f.reader.state(),'self_reflection').state,'no_record')
})

test('C3 optional evidence uses the exact binding and same-instant conflict rule', t => {
  const f=setup(t)
  f.send()
  assert.equal(f.reader.state().observer.status,'fresh')
  for (const bad of [{private:'opaque'}, {to:'opaque'}, {tick:{by:'other',at:start}}, {reflection:start+20000}]) {
    f.tick(1)
    f.send({...observed,...bad})
    const s=f.reader.state()
    assert.equal(s.observer.status,'invalid')
    assert.ok(!JSON.stringify(s).includes('opaque'))
  }
  f.tick(1)
  f.send(observed)
  assert.equal(f.reader.state().observer.status,'fresh')
  f.send({...observed,from:'running'})
  assert.equal(f.reader.state().observer.status,'invalid')
})

test('C2 C3 heartbeat belongs only to the current grant and is never a tick', async t => {
  const f=setup(t)
  const {token}=claimCoordinator(f.dir,'codex',{sessionId:'old'})
  const beat=key=>execFileSync(process.execPath,['src/cli.mjs','heartbeat',f.dir],{env:{TM_LEASE:key}})
  const read=()=>createReader({...f.options,now:Date.now}).state()
  beat(token)
  const old=read()
  assert.ok(old.outer.heartbeatAt)
  assert.ok(!JSON.stringify(old).includes(token))
  assert.ok(old.outer.loops.every(l=>!l.aliveAt))
  const tx=localAuthority(f.dir,{token,sessionId:'old',deliver:()=>true}).prepare({id:'switch',from:'codex',to:'claude'})
  assert.equal(tx.moveLease(structuredClone(tx.offer),'new'),'committed')
  assert.equal(read().outer.heartbeatAt,null)
  await tx.deliver()
  assert.equal(read().outer.heartbeatAt,null)
  beat(currentLease(f.dir).token)
  assert.ok(read().outer.heartbeatAt)
})

test('C2 old reports stay offline even after a read without evidence', t => {
  const f=setup(t)
  f.reader.state()
  f.send({...observed,reporting:start-86400000})
  for (const r of [f.reader,createReader(f.options)])
    assert.equal(loop(r.state(),'reporting').state,'offline')
})

test('C2 host samples never imply run totals on rows, labels or tips', t => {
  const f=setup(t)
  for (const a of [undefined,observed,{...observed,reporting:start+1}]) {
    f.tick(1)
    f.send(a)
    const frame=f.reader.state(), html=f.show(frame)
    for (const id of ['reporting','self_reflection']) {
      const tip=f.ui.run("loopTip('"+id+"')"), row=html.split('id="lp-'+id+'"')[1].split('class="lp-row')[0]
      assert.doesNotMatch(row+tip,/nothing in 24|(?:null|\d+) (?:runs )?in 24|errand not named/i)
      assert.equal(loop(frame,id).runsInWindow,null)
      assert.match(row,/aria-label="[^"]*unknown/i)
    }
  }
})

test('C1 review stays an active task with a stopped session', t => {
  const f=setup(t)
  f.send(observed)
  f.show({...f.reader.state(),pointers:[{id:'Q',project:'shop',status:'revisao',harness:'codex'}]})
  assert.match(f.ui.get('hudSub').textContent,/1 active task/)
  f.ui.run('renderSubagentsDrawer()')
  assert.match(f.ui.get('drawer').innerHTML,/Open tasks \(1\).*codex stopped.*Q.*in review/is)
  f.ui.run("inspectNode({id:'codex',label:'Codex'})")
  assert.match(f.ui.get('drawer').innerHTML,/1 active.*codex stopped/is)
})

test('C3 withdraw a fixed tooltip and the open route on expiry', t => {
  const f=setup(t), {ui}=f
  f.send(observed)
  f.show()
  ui.run("LOOP_HOVER='reporting';$('tip').innerHTML=loopTip(LOOP_HOVER);$('tip').style.opacity='1'")
  f.tick(1)
  f.send({...observed,reporting:null})
  f.show({...f.reader.state(),handoff:{phase:'switch',status:'running',from:'codex',to:'claude'}})
  ui.run('refresh(); openHandoffDrawer()')
  assert.ok(ui.run('HO_OPEN && liveHandoff()'))
  assert.ok(ui.run("$('tip').style.opacity!=='1' || !$('tip').innerHTML.includes('On time')"))
  ui.run('Date.now=()=>'+(start+10002)+';refresh()')
  assert.equal(ui.run('!!liveHandoff() || HO_OPEN'),false)
})

test('C2 an old dispatch stays on hold on identical reads', t => {
  const f=setup(t)
  writeJsonAtomic(f.options.roadmapFile,{stories:[]})
  const event={seq:1,type:'task_dispatched',at:new Date(start-86400000).toISOString()}
  writeFileSync(join(f.dir,'events.jsonl'),JSON.stringify(event)+'\n')
  for(let i=0;i<2;i++) assert.equal(loop(f.reader.state(),'job_shop').state,'holding')
})
