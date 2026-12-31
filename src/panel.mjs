import { createHash } from 'node:crypto'
// The panel: a local page over the state folder. Read-only, except for the usage mode.
import { assertLease, recoveryPending, validSessionGrant } from './handoff.mjs'
import { externalReviewSummary } from './external-review.mjs'
import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeAnalytics } from './analytics.mjs'
import { readJsonSafe, writeJsonAtomic } from './atomic.mjs'
import { changeTasks, statePaths } from './coordinator.mjs'
import { OUTER_SHARE, recordDiscovery } from './discovery.mjs'
import { bindObserver } from './panel-observer.mjs'
import { panelWork } from './panel-obligations.mjs'
import { appendEvent } from './events.mjs'
import { errandRotation, loopHealth } from './loop-health.mjs'
import { measureLoops } from './loop-metrics.mjs'
import { PRESET_MODES } from './outer-loops.mjs'
import { loadRituals } from './rituals.mjs'
import { measureUtilization, usableSlots } from './slots.mjs'

const PAGE = fileURLToPath(new URL('../panel/index.html', import.meta.url))
const MODES = Object.keys(PRESET_MODES)
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/
const FRESH_MS = 15 * 60000

/** The last lines of a JSON Lines file. A missing file has none, and a half-written line is skipped. */
function tail(file, count) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').slice(-count - 1).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
}

/** How many times each value came up, most first. */
const tally = (rows, of) => Object.entries(rows.reduce((n, r) => ({ ...n, [of(r)]: (n[of(r)] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1])

/** The lease token is taken out of everything sent, whichever file or event carried it. */
const scrub = (state, token) => JSON.parse(JSON.stringify(state, (key, value) => {
  if (/token$/i.test(key) && typeof value === 'string') return undefined
  return token && typeof value === 'string' ? value.replaceAll(token, '[lease]') : value
}))

const record = v => v && typeof v === 'object' && !Array.isArray(v)

// Observe a grant, never a live process. Only the host can authenticate the session.
function coordinatorView(doc) {
  const g = doc.coordinator
  if (g === null && Object.keys(doc).every(k => ['coordinator', 'harnesses'].includes(k))) return { state: 'vacant' }
  if (record(g)) {
    if (recoveryPending(g)) return { state: 'recovery_pending' }
    if (validSessionGrant(g) && g.deliveryPending)
      return { state: 'delivery_pending', current: g.current, deliveryPending: true }
    try {
      assertLease(g, g.token, doc)
      if (validSessionGrant(g)) return { state: 'active', current: g.current, deliveryPending: false }
      if (g.current) return { state: g.recoveryOrigin ? 'recovered' : 'legacy', current: g.current }
    } catch { /* Invalid or ineligible. Never infer an active grant. */ }
  }
  return { state: 'unknown' }
}

/** Reads one state folder. Every number the folder cannot support is null, never a guess. */
export function createReader({ dir, roadmapFile, ritualsDir, sample = false, now = Date.now, observer }) {
  if (sample && observer !== undefined) throw Error('Sample data cannot use a panel observer')
  const observe = observer === undefined ? null : bindObserver(dir, observer, now)
  const at = (name) => join(dir, name)
  const freeSince = {} // when each loop last stopped waiting, or when the panel first saw it
  observe?.check(roadmapFile)
  observe?.check(ritualsDir, true)
  const roadmap = () => {
    observe?.check(roadmapFile)
    const doc = roadmapFile ? readJsonSafe(roadmapFile, null) : null
    if (observe && doc && !Array.isArray(doc.stories) && !Array.isArray(doc.projects))
      throw Error('Expected a public roadmap in observer mode')
    return doc
  }
  const projects = () => (roadmap()?.projects ?? []).map((p) => p.id)
  const rituals = () => {
    observe?.check(ritualsDir, true)
    return ritualsDir && existsSync(ritualsDir) ? loadRituals(ritualsDir) : { rituals: [], warnings: [] }
  }

  function settings() {
    const mode = readJsonSafe(at('settings.json'), {}).usageMode
    return { usageMode: MODES.includes(mode) ? mode : 'balanced', availableModes: MODES, modes: MODES.map((id) => ({ id, maxActive: null, discoveryShare: OUTER_SHARE[id] ?? null })) }
  }

  /** The lease token lets its holder change state, so it never leaves this process. */
  function availability() {
    let doc, bytes, mask
    try {
      bytes = readFileSync(statePaths(dir).availability)
      doc = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
    } catch {
      // Salvage an intact mask from the same bytes. Never use lossy text as grant evidence.
      if (bytes) try { mask = JSON.parse(bytes.toString('utf8'))?.coordinator?.token } catch { /* unreadable */ }
    }
    const { harnesses = {} } = doc ?? {}
    const valid = record(doc) && record(harnesses) && Object.values(harnesses).every(record)
    const token = doc?.coordinator?.token ?? mask
    return {
      token: typeof token === 'string' ? token : null,
      view: valid ? { coordinator: coordinatorView(doc), harnesses } : { coordinator: { state: 'unknown' }, harnesses: {} }
    }
  }

  function contact(grant, token) {
    if (!token || !['active','legacy','recovered'].includes(grant.state)) return null
    const beat = readJsonSafe(at('coordinator-alive.json'), null)
    if (!Number.isSafeInteger(beat?.at) || beat.at < 0 || beat.at > now()) return null
    const mark = createHash('sha256').update(grant.current + ':' + token).digest('hex')
    return mark === beat.mark ? beat.at : null
  }

  function outer(pointers, log, plan, obligations, observer, grant, token) {
    const stories = (plan?.stories ?? []).filter(s => s.status !== 'arquivada')
    const live = new Map(pointers.map(p => [p.id, p]))
    const eligible = (s, status) => {
      const p = live.get(s.id), o = p?.obligation
      return !obligations?.unknownIds?.includes(s.id) && (!o || (o.known && !o.open && !(status === 'pronta' && o.accepted))) &&
        (p ? p.status ?? 'pronta' : s.status) === status && (status !== 'pronta' || s.status === 'pronta')
    }
    const done = new Set(stories.filter(s => eligible(s, 'concluida')).map(s => s.id))
    const ready = stories.filter(s => eligible(s, 'pronta') && (s.dependsOn ?? []).every(d => done.has(d)))
    const mode = settings().usageMode
    const { time } = measureLoops({ events: log, samples: [], projects: (plan?.projects || []).map(p => p.id), now: now() })
    const activity = observer?.activity, tick = activity?.tick
    const panelReports = { reporting:activity?.reporting, self_reflection:activity?.reflection }
    const source = id => Object.hasOwn(panelReports, id) ? 'host' : id === 'planning_rituals' ? 'rituals'
      : id === 'job_shop' ? 'task_dispatched' : 'discovery_run'
    // A completed host tick is distinct from CLI contact or an arbitrary append.
    const aliveAt = tick && ['active','recovered'].includes(grant.state) && grant.current === tick.harness &&
      activity.sessions.some(s => s.harness === tick.harness && s.state === 'running') ? new Date(tick.at).toISOString() : null
    const loops = loopHealth({ aliveAt, panelReports, mode, events: log, rituals: rituals().rituals, ready: plan?.stories ? ready.length : null, priorityReady: ready.some((s) => ['P0', 'P1'].includes(s.priority)), eligibleSince: freeSince, outerShare: time.outerShare, now: now() })
    for (const l of loops) {
      if (l.state === 'holding') freeSince[l.id] = new Date(now()).toISOString()
      else if (l.lastAt) freeSince[l.id] ??= l.lastAt
    }
    // The page works out lateness from dueAt, so an unchanged state is not sent again every time.
    return { readyIds: ready.map(s => s.id), heartbeatAt: contact(grant, token),
      loops: loops.map(({ lateMs, ...l }) => ({ ...l, source:source(l.id) })), errands: errandRotation({ mode, events: log, projects: (plan?.projects || []).map(p => p.id), now: now() }) }
  }

  function decisions() {
    const rows = tail(at('decisions.jsonl'), Infinity)
    const today = rows.filter((r) => Date.parse(r.at) >= new Date(now()).setHours(0, 0, 0, 0))
    const compared = rows.filter((r) => typeof r.agrees === 'boolean')
    return {
      total: rows.length, today: today.length,
      costToday: today.some((r) => typeof r.cost_usd === 'number') ? today.reduce((sum, r) => sum + (r.cost_usd || 0), 0) : null, unpriced: today.filter((r) => typeof r.cost_usd !== 'number').length,
      byAsker: tally(rows, (r) => r.asked_by ?? 'not recorded'), byQuestion: tally(rows, (r) => r.question),
      compared: compared.length, agreed: compared.filter((r) => r.agrees).length,
      recent: rows.slice(-6).reverse().map(({ input_sha256, probabilities, ...r }) => r)
    }
  }

  function quota() {
    const last = {}
    for (const q of tail(at('quota-samples.jsonl'), 200)) last[`${q.harness}:${q.window}`] = q
    return Object.values(last).map((q) => {
      const measured = now() - q.at <= FRESH_MS
      return { harness: q.harness, window: q.window, measured, usedPct: measured ? q.usedPct : null, resetsAt: q.resetsAt ? new Date(q.resetsAt).toISOString() : null, at: new Date(q.at).toISOString() }
    })
  }

  function alwaysOn(harnesses, { log, pointers, obligations }) {
    const running = {}
    for (const t of pointers) if (t.status === 'em_curso') running[t.harness] = (running[t.harness] || 0) + 1
    const known = Object.entries(harnesses).filter(([, h]) => h.enabled !== false)
    const capacity = Object.fromEntries(known.filter(([, h]) => Number.isFinite(h.capacity)).map(([id, h]) => [id, h.capacity]))
    return {
      obligations,
      utilization: measureUtilization({ events: log, capacity, availability: harnesses, now: now() }),
      now: known.map(([id, h]) => ({ harness: id, running: running[id] || 0, until: h.until ?? null, ...usableSlots(h, now()), known: Number.isFinite(h.capacity) })),
      loops: measureLoops({ events: log, samples: tail(at('backlog-samples.jsonl'), 1500), projects: projects(), now: now() })
    }
  }

  return {
    settings,
    setMode(mode) {
      if (observe) throw Error('Observer panel is read-only')
      if (!MODES.includes(mode)) throw Object.assign(new Error(`usageMode must be one of: ${MODES.join(', ')}`), { statusCode: 400 })
      writeJsonAtomic(at('settings.json'), { ...readJsonSafe(at('settings.json'), {}), usageMode: mode, updatedAt: new Date(now()).toISOString() })
      return settings()
    },
    rituals: () => { const r = rituals(); return { ...r, rituals: [...r.rituals].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) } },
    state() {
      const { token, view } = availability()
      const { pointers, log, obligations } = panelWork(statePaths(dir))
      const plan = roadmap(), observed = observe ? observe(plan) : { handoff: readJsonSafe(at('last-handoff.json'), null) }
      return scrub({
        at: new Date(now()).toISOString(), sample, roadmap: plan, pointers, obligations, events: log.slice(-40).reverse(),
        availability: view, decisions: decisions(), externalReviews: externalReviewSummary(log, now()),
        outer: outer(pointers, log, plan, obligations, observed.observer, view.coordinator, token), ...observed
      }, token)
    },
    stats() {
      const history = readJsonSafe(at('gh-history.json'), null)
      const work = panelWork(statePaths(dir))
      const { token, view } = availability()
      return scrub({
        ...(observe && { observer: observe(roadmap()).observer }),
        usageMode: settings().usageMode, quota: quota(), alwaysOn: alwaysOn(view.harnesses, work),
        analytics: {
          ...computeAnalytics({ roadmap: roadmap() ?? {}, pointers: { items: work.pointers }, prs: history?.prs ?? [], runs: history?.runs ?? [], rituals: rituals().rituals }),
          source: { github: { measured: Boolean(history), fetchedAt: history?.fetchedAt ?? null, error: null } }
        }
      }, token)
    }
  }
}

/** Serves the page on this computer only. `Host` is checked so that another site cannot reach it through DNS. */
export function createPanel(options) {
  const reader = createReader(options)
  const clients = new Map()
  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)) }
  const keyOf = state => JSON.stringify({ ...state, at: null })
  const timer = setInterval(() => {
    if (!clients.size) return
    try {
      const state = reader.state(), key = keyOf(state)
      for (const [res, last] of clients) {
        res.write(last === key ? 'event: checked\ndata: ok\n\n' : `data: ${JSON.stringify(state)}\n\n`)
        clients.set(res, key)
      }
    } catch {
      // EventSource will reconnect and receive a full snapshot after recovery.
      for (const res of clients.keys()) res.end()
      clients.clear()
    }
  }, 2000)
  timer.unref()

  function saveMode(req, res) {
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'send application/json' })
    let body = ''
    req.on('data', (c) => { body += c; if (body.length > 4096) { json(res, 413, { error: 'too large' }); req.destroy() } })
    req.on('end', () => {
      if (res.writableEnded) return
      try { json(res, 200, reader.setMode(JSON.parse(body)?.usageMode)) } catch (err) {
        const status = err.statusCode ?? (err instanceof SyntaxError ? 400 : 500)
        json(res, status, { error: status < 500 ? err.message : 'could not save the setting' })
      }
    })
  }

  const server = createServer((req, res) => {
    try {
      if (!LOCAL.test(req.headers.host ?? '')) return json(res, 403, { error: 'open the panel at 127.0.0.1' })
      const path = req.url.split('?')[0]
      if (options.observer === undefined && path === '/api/settings' && req.method === 'POST') return saveMode(req, res)
      if (req.method !== 'GET') return json(res, 405, { error: 'read-only' })
      if (path === '/api/settings') return json(res, 200, reader.settings())
      if (path === '/api/state') return json(res, 200, reader.state())
      if (path === '/api/stats') return json(res, 200, reader.stats())
      if (path === '/api/rituals') return json(res, 200, reader.rituals())
      if (path === '/events') {
        const first = reader.state()
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
        res.write(`data: ${JSON.stringify(first)}\n\n`)
        clients.set(res, keyOf(first))
        return req.on('close', () => clients.delete(res))
      }
      if (path !== '/' && path !== '/index.html') return json(res, 404, { error: 'not found' })
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'" })
      res.end(readFileSync(PAGE))
    } catch {
      if (!res.headersSent) json(res, 500, { error: 'the state could not be read; run turnmesh doctor or try again' })
    }
  })
  server.on('close', () => clearInterval(timer))
  return server
}

/** Checks a state folder before serving it, with what to do when it is not one. */
export function checkStateDir(dir) {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`no such folder: ${dir}. Start with: turnmesh panel --sample`)
  const { log, pointers } = statePaths(dir)
  if (!existsSync(log) && !existsSync(pointers)) throw new Error(`${dir} has no events.jsonl or pointers.json. Create pointers.json there with {"items":[]}, then add a task: turnmesh coordinate ${dir} add '{"id":"T-1","title":"First task"}'`)
}

/** Fills a folder with an invented project, through the same functions that record real work. The page labels it as sample data. */
export function writeSample(dir, now = Date.now()) {
  const ago = (min) => new Date(now - min * 60000).toISOString()
  const story = (id, title, milestoneId, workstreamId, status, priority, dependsOn = []) => ({ id, milestoneId, workstreamId, title, kind: 'code', status, priority, effort: 'S', dependsOn, contract: { doneCriteria: [{ id: 'C1', text: 'The new test fails without the change and passes with it' }], writeScope: ['src/'], size: { files: 4, lines: 200 } } })
  const stories = [
    story('SHOP-1', 'The cart survives a page reload', 'ms-shop', 'ws-shop', 'concluida', 'P1'),
    story('SHOP-2', 'Checkout shows why a card was refused', 'ms-shop', 'ws-shop', 'pronta', 'P0', ['SHOP-1']),
    story('SHOP-3', 'A slow payment is not charged twice', 'ms-shop', 'ws-shop', 'pronta', 'P0', ['SHOP-1']),
    story('SHOP-4', 'Receipts arrive by email', 'ms-shop', 'ws-shop', 'pronta', 'P2', ['SHOP-2']),
    story('API-1', 'Search answers in under 200 ms', 'ms-api', 'ws-api', 'concluida', 'P1'),
    story('API-2', 'A bad request says which field is wrong', 'ms-api', 'ws-api', 'pronta', 'P1'),
    story('API-3', 'Old keys can be rotated without downtime', 'ms-api', 'ws-api', 'pronta', 'P2', ['API-2'])
  ]
  writeJsonAtomic(join(dir, 'roadmap.json'), {
    version: 1, updatedAt: ago(0),
    projects: [{ id: 'shop', name: 'Sample shop', priority: 'P0', color: '#57b89c' }, { id: 'api', name: 'Sample API', priority: 'P1', color: '#d9a441' }],
    workstreams: [{ id: 'ws-shop', project: 'shop', name: 'Checkout', order: 1 }, { id: 'ws-api', project: 'api', name: 'Public API', order: 2 }],
    milestones: [{ id: 'ms-shop', workstreamId: 'ws-shop', title: 'Checkout people can trust' }, { id: 'ms-api', workstreamId: 'ws-api', title: 'An API that explains itself' }],
    stories
  })
  writeJsonAtomic(statePaths(dir).availability, { coordinator: { current: 'claude' }, harnesses: { claude: { available: true, start: 'auto', capacity: 2 }, antigravity: { available: true, start: 'auto', capacity: 3 }, grok: { available: false, start: 'auto', capacity: 2, until: new Date(now + 5 * 3600000).toISOString() }, gemini: { available: true, start: 'none', capacity: 1 }, codex: { enabled: false } } })
  writeJsonAtomic(statePaths(dir).pointers, { items: [] })
  const change = (min, action, id, more = {}) => changeTasks(dir, { action, ids: [id], ...more }, { now: () => ago(min) })
  const project = (id) => id.startsWith('SHOP') ? 'shop' : 'api'
  const steps = []
  for (const [id, harness, from, to] of [['SHOP-1', 'claude', 300, 262], ['API-1', 'antigravity', 240, 205], ['SHOP-2', 'claude', 14, null], ['SHOP-3', 'antigravity', 9, null], ['API-2', 'antigravity', 4, null]]) {
    steps.push([from, () => {
      change(from, 'add', id, { item: { id, title: stories.find((s) => s.id === id).title, kind: 'code', harness, project: project(id) } })
      change(from, 'start', id, { harness })
    }])
    if (to !== null) steps.push([to, () => change(to, 'close', id, { note: 'Sample: tests pass' })])
  }
  for (const [min, loop, proj, routine] of [[190, 'bug_hunt', 'shop', 'test-least-tested'], [20, 'proactive_horizon', 'api', 'watch-competitors-and-literature'], [35, 'bug_hunt', 'api', 'find-and-report-bugs']]) {
    steps.push([min, () => recordDiscovery(dir, { loop, project: proj, routine, looked: ['sample'], filed: [], nothingBecause: 'sample data' }, { stories, now: () => ago(min) })])
  }
  const review = (min, type, more) => steps.push([min, () => appendEvent(statePaths(dir).log, { type: `external_review_${type}`, at: ago(min), repo: 'sample/shop', ...more })])
  review(52, 'requested', { reviewer: 'openrouter', pr: 11, model: 'sample/model:free' })
  review(51, 'completed', { reviewer: 'openrouter', pr: 11, model: 'sample/model:free', inputTokens: 4100, outputTokens: 380, costUsd: 0, findings: [{ id: 'F1', claim: 'Sample finding' }] })
  review(3, 'requested', { reviewer: 'github', pr: 12 })
  // The log keeps the order it is written in, so the oldest step goes first.
  for (const [, run] of steps.sort((a, b) => b[0] - a[0])) run()
}
