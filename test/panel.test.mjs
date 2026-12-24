import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkStateDir, createPanel, createReader, writeSample } from '../src/panel.mjs'
import { validateRoadmap } from '../src/roadmap.mjs'

const page = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
const setup = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-panel-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, roadmapFile: join(dir, 'roadmap.json') }
}
const serve = async (t, options) => {
  const server = createPanel(options)
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  t.after(() => { server.closeAllConnections(); server.close() })
  const { port } = server.address()
  return (path, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, no) => {
    const req = request({ port, host: '127.0.0.1', path, method, headers }, (res) => { let text = ''; res.on('data', (c) => { text += c }); res.on('end', () => ok({ status: res.statusCode, text })) })
    req.on('error', no)
    req.end(body)
  })
}

test('the sample is a valid roadmap with work running, and says it is a sample', (t) => {
  const o = setup(t)
  writeSample(o.dir)
  assert.deepEqual(validateRoadmap(JSON.parse(readFileSync(o.roadmapFile, 'utf8'))).errors, [])
  const state = createReader({ ...o, sample: true }).state()
  assert.equal(state.sample, true)
  assert.equal(state.pointers.filter((p) => p.status === 'em_curso').length, 3)
  assert.equal(state.outer.loops.find((l) => l.id === 'bug_hunt').runsInWindow, 2)
  assert.equal(state.outer.errands.unnamed, 0)
  assert.ok(state.events.every((e, i, all) => i === 0 || Date.parse(all[i - 1].at) >= Date.parse(e.at)), 'newest first')
  assert.equal(createReader(o).state().sample, false)
})

test('the lease token never leaves the process', async (t) => {
  const o = setup(t)
  writeSample(o.dir)
  writeFileSync(join(o.dir, 'last-availability.json'), JSON.stringify({ coordinator: { current: 'claude', token: 'HO-secret' }, harnesses: {} }))
  const get = await serve(t, o)
  for (const path of ['/api/state', '/api/stats', '/api/settings', '/api/rituals']) {
    const res = await get(path)
    assert.equal(res.status, 200, path)
    assert.ok(!res.text.includes('HO-secret'), path)
  }
  assert.equal(JSON.parse((await get('/api/state')).text).availability.coordinator.current, 'claude')
})

test('an almost empty folder gives unknown numbers, not invented ones', (t) => {
  const o = setup(t)
  assert.throws(() => checkStateDir(o.dir), /turnmesh coordinate .* add/)
  assert.throws(() => checkStateDir(join(o.dir, 'nope')), /panel --sample/)
  writeFileSync(join(o.dir, 'pointers.json'), '{"items":[]}')
  checkStateDir(o.dir)
  const reader = createReader(o), stats = reader.stats()
  assert.equal(stats.analytics.source.github.measured, false)
  assert.equal(stats.alwaysOn.utilization.pct, null)
  assert.deepEqual(stats.quota, [])
  assert.ok(reader.state().outer.loops.filter((l) => l.id !== 'job_shop').every((l) => l.lastAt === null))
})

test('an old quota reading is not shown as current', (t) => {
  const o = setup(t), now = Date.now()
  writeFileSync(join(o.dir, 'quota-samples.jsonl'), [{ harness: 'claude', window: '5h', usedPct: 40, at: now - 60000 }, { harness: 'grok', window: 'weekly', usedPct: 90, at: now - 3600000 }].map((q) => JSON.stringify(q)).join('\n') + '\n{"harn')
  assert.deepEqual(createReader(o).stats().quota.map((q) => [q.harness, q.measured, q.usedPct]), [['claude', true, 40], ['grok', false, null]])
})

test('decisions are counted by who asked, and an old line without a name is not guessed', (t) => {
  const o = setup(t), at = new Date().toISOString()
  writeFileSync(join(o.dir, 'decisions.jsonl'), [{ at, question: 'next_story', asked_by: 'coordinator', ok: true, agrees: false, cost_usd: 0.001 }, { at, question: 'next_story', asked_by: 'coordinator', ok: true, agrees: true, cost_usd: 0.001 }, { at, question: 'review_blocks', ok: false, cost_usd: null }].map((r) => JSON.stringify(r)).join('\n'))
  const d = createReader(o).state().decisions
  assert.deepEqual(d.byAsker, [['coordinator', 2], ['not recorded', 1]])
  assert.deepEqual([d.total, d.compared, d.agreed, d.unpriced], [3, 2, 1, 1])
})

test('only this computer can read it, and only the mode can be changed', async (t) => {
  const o = setup(t)
  writeSample(o.dir)
  const get = await serve(t, o), post = (body, type = 'application/json') => get('/api/settings', { method: 'POST', headers: { 'content-type': type }, body })
  assert.equal((await get('/')).status, 200)
  assert.equal((await get('/api/state', { headers: { host: 'evil.example' } })).status, 403)
  assert.equal((await get('/api/state', { method: 'DELETE' })).status, 405)
  assert.equal((await get('/../package.json')).status, 404)
  assert.equal((await post('{"usageMode":"balanced"}', 'text/plain')).status, 415)
  assert.equal((await post('{"usageMode":"nope"}')).status, 400)
  assert.equal((await post('not json')).status, 400)
  assert.equal(JSON.parse((await post('{"usageMode":"lean_conserve"}')).text).usageMode, 'lean_conserve')
  assert.equal(JSON.parse((await get('/api/settings')).text).usageMode, 'lean_conserve')
})

test('the page loads nothing from outside and carries no personal path', () => {
  assert.doesNotMatch(page, /<(script|link|img|iframe)[^>]+(src|href)=["']?https?:/i)
  assert.doesNotMatch(page, /\/Users\/|\/home\/|[\w.+-]+@[\w-]+\.\w{2,}/)
})

test('the lease token is taken out of the handoff record and the events too', async (t) => {
  const o = setup(t)
  writeSample(o.dir)
  writeFileSync(join(o.dir, 'last-availability.json'), JSON.stringify({ coordinator: { current: 'claude', token: 'HO-secret' }, harnesses: {} }))
  writeFileSync(join(o.dir, 'last-handoff.json'), JSON.stringify({ id: 'h', token: 'HO-secret', resume: 'use HO-secret' }))
  const state = createReader(o).state()
  assert.ok(!JSON.stringify(state).includes('HO-secret'))
  assert.equal(state.handoff.id, 'h')
})

test('no id from a file is pasted into an inline handler, and the page cannot call out', async (t) => {
  assert.doesNotMatch(page, /click="[^"]*'\$\{/)
  const arg = new Function(`${page.match(/const esc = [^\n]*\n/)[0]}${page.match(/const arg = [^\n]*\n/)[0]}; return arg`)()
  const hostile = `X');alert(1)//"<`
  const decoded = arg(hostile).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  assert.equal(new Function(`return ${decoded}`)(), hostile)
  const o = setup(t)
  writeSample(o.dir)
  const server = createPanel(o)
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  t.after(() => { server.closeAllConnections(); server.close() })
  const res = await fetch(`http://127.0.0.1:${server.address().port}/`)
  assert.match(res.headers.get('content-security-policy'), /connect-src 'self'/)
})
