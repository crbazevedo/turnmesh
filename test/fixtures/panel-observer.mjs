// An independent view of the fixed schedule. No panel projectors or Core imports.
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
  run(readFileSync(new URL('../../panel/index.html', import.meta.url), 'utf8').split('<script>')[1].split('</script>')[0])
  return { get, run, send: frame => stream.onmessage({ data: JSON.stringify(frame) }), disconnect: () => stream.onerror() }
}

export function compare(trace, from, to) {
  const ui = page()
  const label = () => ui.get('cmdCoordLabel').textContent
  const marker = () => ui.run('COORDINATOR_ID')
  const open = () => ui.get('drawer').classList.contains('open')
  for (const { view, stage, writers, receipts, releases, stopped, time } of trace) {
    const early = ['unknown', 'vacant'].includes(stage)
    const pending = ['uncertain', 'stale', 'pending'].includes(stage)
    const after = ['resumed', 'confirmed', 'released'].includes(stage)
    const holder = early || pending ? null : after ? to : from
    const posted = ['confirmed', 'released'].includes(stage), finished = stage === 'released'
    assert.deepEqual(writers, holder ? [holder] : [], 'writer set')
    assert.equal(view.availability.coordinator.current ?? null, pending ? to : holder, 'holder')
    const expected = early || stage === 'accepted' ? 'missing' : stage === 'stale' ? 'stale' : 'fresh'
    assert.equal(view.observer.status, expected, 'freshness')
    if (expected === 'fresh') {
      assert.equal(view.observer.at, time, 'snapshot clock')
      assert.equal(view.observer.watcher, stage === 'interrupted' ? 'silent' : stage === 'uncertain' ? 'unknown' : 'watching')
    }
    const h = view.handoff
    if (expected !== 'fresh' || stage === 'interrupted') assert.equal(h, null, 'withdrawal')
    else {
      assert.deepEqual([h.from, h.to, h.rehearsal], [from, to, true], 'route')
      assert.equal(h.status, after ? 'concluded' : pending ? 'failed' : 'running')
      assert.equal(h.outcome, stage === 'uncertain' ? 'uncertain' : pending ? 'delivery_pending' : undefined)
    }
    ui.send(view)
    assert.equal(ui.get('sigText').textContent, 'Live')
    assert.equal(marker(), holder, 'active marker')
    assert.match(label(), early ? new RegExp(stage) : pending ? /delivery pending.*paused/ : /active grant/)
    if (stage === 'uncertain' || stage === 'pending') {
      ui.run('openHandoffDrawer()')
      assert.ok(open())
      assert.match(ui.get('drawer').innerHTML, stage === 'uncertain' ? /uncertain/ : /delivery pending/)
    }
    if (stage === 'stale') assert.equal(open(), false, 'stale drawer')
    if (early) continue
    assert.deepEqual([receipts, releases, stopped], [Number(posted), Number(finished), finished], 'ledger')
    assert.deepEqual([view.obligations.known, view.obligations.accepted, view.obligations.unpublished, view.obligations.held],
      [true, 1, Number(!posted), Number(!finished)], 'debt')
    const p = view.pointers.find(t => t.id === 'T').obligation
    assert.deepEqual([p.known, p.accepted, p.published, p.held, p.open], [true, true, posted, Number(!finished), !finished], 'task')
    const feed = ui.get('pulseList').innerHTML
    assert.match(feed, /Accepted: T/)
    assert.equal(feed.includes('Publication confirmed: T'), posted)
    assert.equal(feed.includes('Slot released: T'), finished)
    ui.run("openTask('T')")
    const detail = ui.get('drawer').innerHTML
    assert.match(detail, posted ? /publication confirmed/ : /publication unconfirmed/)
    assert.match(detail, finished ? /all slots released/ : /1 held slot/)
    if (stage === 'uncertain') ui.run('openHandoffDrawer()')
    if (stage === 'resumed') {
      ui.disconnect()
      assert.equal(marker(), null)
      assert.match(label(), /stale/)
      ui.send(view)
      assert.equal(marker(), to)
    }
  }
}

// Inject one contradiction at a time. A missing component or unrelated throw cannot pass.
export function controls(trace, from, to) {
  for (const [stage, message, alter] of [
    ['pending', 'writer set', x => x.writers.push(from, to)],
    ['resumed', 'holder', x => { x.view.availability.coordinator.current = from }],
    ['prepared', 'snapshot clock', x => { x.view.observer.at -= 10001 }],
    ['stale', 'freshness', x => { x.view.observer.status = 'fresh' }],
    ['stale', 'withdrawal', x => { x.view.handoff = {} }],
    ['resumed', 'route', x => { x.view.handoff.to = from }],
    ['interrupted', 'debt', x => { x.view.obligations.unpublished = 0 }],
    ['confirmed', 'task', x => { x.view.pointers[0].obligation.held = 0 }],
    ['released', 'ledger', x => { x.receipts++ }],
    ['released', 'ledger', x => { x.stopped = false }]
  ]) {
    const copy = structuredClone(trace)
    alter(copy.find(x => x.stage === stage))
    assert.throws(() => compare(copy, from, to), err => err.code === 'ERR_ASSERTION' && err.message.startsWith(message))
  }
}
