/**
 * Automated coordinator handoff (TM-132).
 *
 * Forecast an outage from measured quota, pick the successor with the most
 * headroom, and move the lease only after the successor proves it holds the
 * current state. On an uncertain switch inspect the committed grant before recovery.
 */
import { createHash, randomUUID } from 'node:crypto'

export const HANDOFF_PHASES = Object.freeze(['prepare', 'start', 'verify', 'switch', 'drain'])
export const HANDOFF_DEFAULTS = Object.freeze({ leadMinutes: 30, hardPct: 92, maxAgeMs: 15 * 60000, lookbackMs: 90 * 60000, minHeadroomPct: 15, shortOutageMin: 15, retryMs: 15 * 60000, passOverMs: 60 * 60000, recoveredPct: 30, stalledMs: 15 * 60000 })

const isPct = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100
const minutes = (ms) => ms / 60000

/**
 * Forecasts one quota window. Samples: { at: ms, usedPct, resetsAt: ms|null }.
 * Without a fresh sample the answer is measured:false, never a guess. The burn
 * rate only uses samples since the last reset.
 */
export function forecastWindow(samples, { now, ...opts }) {
  const o = { ...HANDOFF_DEFAULTS, ...opts }
  const rows = samples.filter((s) => isPct(s?.usedPct) && Number.isFinite(s.at) && s.at <= now).sort((a, b) => a.at - b.at)
  const last = rows.at(-1)
  const expired = last && Number.isFinite(last.resetsAt) && last.resetsAt <= now
  if (!last || expired || now - last.at > o.maxAgeMs) return { measured: false, usedPct: null, minutesLeft: null, minutesToReset: null, due: false }

  let first = last
  for (let i = rows.length - 2; i >= 0; i -= 1) {
    const beforeReset = Number.isFinite(rows[i].resetsAt) && rows[i].resetsAt <= last.at
    if (beforeReset || rows[i].usedPct > first.usedPct || last.at - rows[i].at > o.lookbackMs) break
    first = rows[i]
  }
  const span = minutes(last.at - first.at)
  const rate = span >= 5 ? (last.usedPct - first.usedPct) / span : null
  const minutesLeft = rate > 0 ? Math.max(0, (100 - last.usedPct) / rate - minutes(now - last.at)) : null
  const minutesToReset = Number.isFinite(last.resetsAt) ? minutes(last.resetsAt - now) : null
  const resetsFirst = minutesToReset !== null && minutesToReset <= (last.usedPct >= o.hardPct ? o.shortOutageMin : minutesLeft ?? Infinity)
  const due = !resetsFirst && (last.usedPct >= o.hardPct || (minutesLeft !== null && minutesLeft <= o.leadMinutes))
  return { measured: true, usedPct: last.usedPct, minutesLeft, minutesToReset, due }
}

/** `windows` maps a window name to its samples; the first exhausted window decides. */
export function forecastOutage(windows, opts) {
  const all = Object.entries(windows || {}).map(([window, samples]) => ({ window, ...forecastWindow(samples, opts) }))
  const measured = all.filter((w) => w.measured)
  const due = measured.filter((w) => w.due).sort((a, b) => (a.minutesLeft ?? 0) - (b.minutesLeft ?? 0))[0] ?? null
  return {
    measured: measured.length > 0 && measured.length === all.length,
    headroomPct: measured.length && measured.length === all.length ? Math.min(...measured.map((w) => 100 - w.usedPct)) : null,
    // Known even when another window is unread: the real headroom cannot be higher.
    headroomCeilingPct: measured.length ? Math.min(...measured.map((w) => 100 - w.usedPct)) : null,
    due: due !== null,
    window: due?.window ?? null,
    minutesLeft: due?.minutesLeft ?? null,
    windows: all
  }
}

/**
 * Candidates: { harness, enabled, available, start: 'auto'|'manual'|'none',
 * headroomPct: number|null, headroomCeilingPct?: number|null, billsPastPlan?: boolean, priority }. Measured headroom ranks first, most
 * left first. Unmeasured candidates follow by priority and stay labelled.
 * Automatic starts outrank manual ones: a manual one needs the user. One that
 * bills past its plan is only a candidate while its quota is measured.
 */
export function rankSuccessors(candidates, { from, ...opts } = {}) {
  const o = { ...HANDOFF_DEFAULTS, ...opts }
  const excluded = []
  const ranked = []
  for (const c of candidates) {
    const ceiling = c.headroomPct ?? c.headroomCeilingPct
    const reason = c.harness === from ? 'current_coordinator'
      : c.enabled !== true ? 'disabled'
        : c.available !== true ? 'unavailable'
          : c.start !== 'auto' && c.start !== 'manual' ? 'cannot_coordinate'
            : isPct(ceiling) && ceiling < o.minHeadroomPct ? 'low_quota'
              : c.billsPastPlan === true && !isPct(c.headroomPct) ? 'quota_unmeasured' : null
    if (reason) excluded.push({ harness: c.harness, reason })
    else ranked.push({ harness: c.harness, start: c.start, headroomPct: isPct(c.headroomPct) ? c.headroomPct : null, measured: isPct(c.headroomPct), priority: c.priority ?? 99 })
  }
  ranked.sort((a, b) => (a.start === 'auto' ? 0 : 1) - (b.start === 'auto' ? 0 : 1) ||
    Number(b.measured) - Number(a.measured) || (b.headroomPct ?? 0) - (a.headroomPct ?? 0) || a.priority - b.priority)
  return { ranked, excluded }
}

/**
 * What a quota guard does with one reading. It decides only; the caller acts,
 * then sets `retryAt` to now + retryMs and `failedAt[harness]` for each one that
 * could not start. `handoff` is the latest projectHandoff(), or null.
 * Returns { state: 'unmeasured'|'ok'|'due', withdraw: null|'quota_back'|'automatic_successor',
 * tryInOrder: null|harness[] }. An empty tryInOrder means nobody can take over.
 */
export function guardStep({ forecast, handoff = null, ranked = [], failedAt = {}, retryAt = 0, now, ...opts }) {
  const o = { ...HANDOFF_DEFAULTS, ...opts }
  const waiting = handoff?.status === 'waiting'
  // Judged by its last step, since one may be accepted long after it started. A crashed one stops counting.
  const lastStepAt = Math.max(...[handoff?.startedAt, ...(handoff?.steps ?? []).map((s) => s.at)].map((t) => new Date(t ?? 0).getTime()))
  const running = handoff?.status === 'running' && now - lastStepAt < o.stalledMs
  // One window about to run out is enough to act, even when another is unread.
  if (!forecast?.due) {
    if (!forecast?.measured) return { state: 'unmeasured', withdraw: null, tryInOrder: null }
    // Left open, a handoff nobody accepted would block the next one.
    return { state: 'ok', withdraw: waiting && forecast.headroomPct >= o.recoveredPct ? 'quota_back' : null, tryInOrder: null }
  }
  const usable = ranked.filter((r) => !(now - failedAt[r.harness] < o.passOverMs))
  // A successor that starts by itself is better than waiting for a person.
  const replace = waiting && usable[0]?.start === 'auto'
  const act = replace || (!waiting && !running && now >= retryAt)
  return { state: 'due', withdraw: replace ? 'automatic_successor' : null, tryInOrder: act ? (usable.length ? usable : ranked).map((r) => r.harness) : null }
}

/**
 * Whether to hand the role back because its holder ran out right after taking it.
 * `outage` is the holder's known outage, { until: ms|null }, or null. `previous`
 * is { harness, headroomPct: number|null, outage? }. It decides only: the caller
 * moves the lease with compare-and-swap and a fresh token, and restarts that tick.
 */
export function guardReturn({ lease, outage = null, previous = null, now, ...opts }) {
  const o = { ...HANDOFF_DEFAULTS, ...opts }
  const out = (x) => Boolean(x) && !(Number.isFinite(x.until) && x.until <= now)
  const stay = (reason) => ({ return: false, to: null, reason })
  if (!out(outage)) return stay('no_outage')
  if (!previous?.harness || previous.harness === lease?.current) return stay('no_previous_holder')
  if (out(previous.outage)) return stay('previous_out')
  // Unknown quota is not healthy: returning would be a guess.
  if (!isPct(previous.headroomPct)) return stay('previous_unmeasured')
  if (previous.headroomPct < o.minHeadroomPct) return stay('previous_out')
  return { return: true, to: previous.harness, reason: 'coordinator_out' }
}

/** The successor must repeat facts from the brief; any mismatch blocks the switch. */
export function verifyAck(ack, expected) {
  const problems = []
  const keys = ['handoffId', 'lastSeq', 'nextAction']
  if (expected.revision !== undefined) keys.push('revision')
  for (const key of keys) {
    if (expected[key] === undefined) throw new Error(`expected.${key} is required`)
    if (ack?.[key] !== expected[key]) problems.push(`${key}: expected ${JSON.stringify(expected[key])}, got ${JSON.stringify(ack?.[key])}`)
  }
  const want = [...expected.openTasks].sort()
  const ids = ack?.openTasks
  const got = Array.isArray(ids) && new Set(ids).size === ids.length && ids.every(id => typeof id === 'string' && id.trim())
    ? [...ids].sort() : null
  if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`openTasks: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`)
  return { ok: problems.length === 0, problems }
}

// A pending or damaged recovery grant never gives business authority.
// A legacy port projects away metadata. Tag both private grants so that a
// projection can only refuse a switch, never authorize one.
export const CUSTODY_PREFIX = 'tm-custody-v1/'
export const custodySeal = row => createHash('sha256').update(JSON.stringify(row)).digest('hex')
export function recoveryPending(lease) {
  if (!lease) return false
  if (Object.hasOwn(lease, 'pendingRecovery')) return true
  if (!Object.hasOwn(lease, 'recoveryOrigin') && !Object.hasOwn(lease, 'custodySeal'))
    return typeof lease.token === 'string' && lease.token.startsWith(CUSTODY_PREFIX)
  const { custodySeal: pin, ...row } = lease
  return !row.recoveryOrigin || pin !== custodySeal(row)
}

const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v)

export function validSessionGrant(g) {
  return g?.grantVersion === 2 && Object.keys(g).length === 6 && typeof g.deliveryPending === 'boolean' &&
    typeof g.current === 'string' && !!g.current.trim() && typeof g.sessionId === 'string' && !!g.sessionId.trim() &&
    uuid(g.token) && uuid(g.grantId) && g.token !== g.grantId
}

export function sessionEligible(doc, tool, session) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false
  const { harnesses: tools = {} } = doc
  if (!tools || typeof tools !== 'object' || Array.isArray(tools)) return false
  if (!Object.hasOwn(tools, tool)) return true
  const entry = tools[tool]
  return entry && typeof entry === 'object' && !Array.isArray(entry) &&
    (session === undefined || entry.sessionId === undefined || entry.sessionId === session) &&
    rankSuccessors([{ enabled: true, available: true, start: 'manual', ...entry, harness: tool }]).ranked.length === 1
}

/** Session grants also require the availability snapshot read under the same lock. */
export function assertLease(lease, token, availability) {
  if (lease == null) return
  if (typeof lease !== 'object' || Array.isArray(lease)) throw new Error('invalid coordinator grant')
  if (recoveryPending(lease)) throw new Error('coordinator recovery in progress')
  const fields = Object.keys(lease)
  const plain = fields.every(k => k === 'current' || k === 'token')
  if (plain && fields.length && (!text(lease.current) || (Object.hasOwn(lease, 'token') && !text(lease.token))))
    throw new Error('invalid coordinator grant')
  const custody = fields.length === 4 && lease.recoveryOrigin && lease.custodySeal &&
    typeof lease.token === 'string' && lease.token.startsWith(CUSTODY_PREFIX) && text(lease.current)
  if (!plain && !custody) {
    if (!validSessionGrant(lease) || lease.deliveryPending || lease.token !== token ||
        !sessionEligible(availability, lease.current, lease.sessionId)) throw new Error('invalid session grant')
    return
  }
  if (lease.token && lease.token !== token) throw new Error(`lease held by ${lease.current}; this session may no longer change state`)
}

// Share the key across module loads. Each adapter owns its own run state.
const automatic = Symbol.for('turnmesh.handoff.automatic.v1')

/**
 * Runs the phases in order, emitting one event per transition. `steps[phase]`
 * may return { detail, sessionId, resume, waiting }. `waiting` pauses for the
 * user; call again with `resumeAt: 'verify'` once a session accepts.
 * `record({ id })`, such as panelRecorder(), films a real handoff (TM-189): it resolves to
 * { stop() -> path }. One clip per call, so a wait for the user ends one and resuming starts
 * another. No video never stops the handoff; a `handoff_video` event says why there is none.
 */
export async function runHandoff({ id, from, to, reason, rehearsal, resumeAt = null, emit, steps, record, recordTimeoutMs }) {
  const options = { id, from, to, reason, rehearsal, resumeAt, emit, steps, record, recordTimeoutMs }
  const methods = HANDOFF_PHASES.map(phase => steps[phase])
  const owner = methods.map(method => method?.[automatic]).find(Boolean)
  if (!owner) return runSteps(options)
  const phase = resumeAt ?? 'prepare'
  if (owner.busy || methods.some((method, i) => method !== owner.methods[i]) ||
      ['id', 'from', 'to'].some(key => options[key] !== owner[key]) ||
      (resumeAt !== null && owner.next !== resumeAt)) {
    return { status: 'failed', phase, error: 'automatic handoff unavailable' }
  }
  // Reserve before any callback, including the recorder and event sink.
  owner.busy = true
  try {
    if (resumeAt === null) { owner.session = owner.next = undefined; owner.reset?.() }
    const pinned = Object.fromEntries(HANDOFF_PHASES.map((key, i) => [key, methods[i]]))
    return await runSteps({ ...options, steps: pinned }, owner)
  } finally {
    owner.busy = false
  }
}

async function runSteps({ id, from, to, reason, rehearsal = false, resumeAt = null, emit, steps, record = null, recordTimeoutMs = RECORD_DEFAULTS.timeoutMs }, owner) {
  const startAt = resumeAt === null ? 0 : HANDOFF_PHASES.indexOf(resumeAt)
  if (startAt < 0 || (resumeAt !== null && startAt === 0)) throw new Error(`cannot resume at: ${resumeAt}`)
  for (const phase of HANDOFF_PHASES) if (typeof steps[phase] !== 'function') throw new Error(`missing step: ${phase}`)
  // Recording starts first, so the clip shows the handoff from its beginning.
  const camera = record && !rehearsal ? await startRecording(record, id, recordTimeoutMs) : null
  let video = null
  const say = (path, why = null) => {
    video = { path, reason: why }
    try { emit({ type: 'handoff_video', id, ...video }) } catch { /* the video never stops the handoff */ }
  }
  // After the last event, so a failure or a returned role is on film too.
  const finish = async () => {
    if (!camera?.recorder || video) return
    try {
      const path = await bounded(recordTimeoutMs, 'the recorder', () => camera.recorder.stop())
      say(path || null, path ? null : 'the recorder saved no file')
    } catch (err) {
      say(null, firstLine(err))
    }
  }
  try {
    if (resumeAt === null) emit({ type: 'handoff_started', id, from, to, reason, rehearsal })
    else emit({ type: 'handoff_step', id, phase: HANDOFF_PHASES[startAt - 1], status: 'done', detail: 'accepted' })
    if (camera?.reason) say(null, camera.reason)
    const result = await runPhases({ id, from, to, rehearsal, startAt, emit, steps }, owner)
    await finish()
    return camera ? { ...result, video } : result
  } finally {
    await finish() // also when emit throws
  }
}

async function runPhases({ id, from, to, rehearsal, startAt, emit, steps }, owner) {
  const facts = { ...owner?.session }
  const warnings = []
  for (const phase of HANDOFF_PHASES.slice(startAt)) {
    emit({ type: 'handoff_step', id, phase, status: 'running' })
    // A long step reports that it is alive, or guardStep takes it for a crashed one.
    const beat = (detail) => emit({ type: 'handoff_step', id, phase, status: 'running', detail })
    let out
    try {
      if (owner) owner.next = undefined
      out = (await steps[phase](facts, beat, owner)) || {}
      if (owner) {
        if (phase === 'start') owner.session = { sessionId: out.sessionId, resume: out.resume }
        owner.next = HANDOFF_PHASES[HANDOFF_PHASES.indexOf(phase) + 1]
      }
    } catch (err) {
      const error = String(err?.message || err)
      emit({ type: 'handoff_step', id, phase, status: 'failed', detail: error })
      if (phase === 'drain' && !owner?.finalCheck) { warnings.push(error); continue }
      const verdict = owner?.finalCheck ? { outcome: err.outcome } : {}
      emit({ type: 'handoff_failed', id, phase, error, ...verdict })
      return { status: 'failed', phase, error, ...verdict }
    }
    for (const key of ['sessionId', 'resume']) if (out[key]) facts[key] = out[key]
    emit({ type: 'handoff_step', id, phase, status: out.waiting ? 'waiting' : 'done', detail: out.detail ?? null, ...facts })
    if (out.waiting) return { status: 'waiting', phase, ...facts }
  }
  try { owner?.finalCheck?.() } catch (err) {
    const outcome = err instanceof TransferFailure && err.outcome === 'superseded' ? 'superseded' : 'uncertain'
    const failure = { id, phase: 'drain', error: 'handoff ' + outcome, outcome }
    emit({ type: 'handoff_failed', ...failure })
    return { status: 'failed', ...failure }
  }
  emit({ type: 'handoff_concluded', id, from, to, rehearsal, warnings, ...facts })
  return { status: 'concluded', warnings, ...facts }
}

/** Latest handoff as the panel shows it, or null. */
export function projectHandoff(events) {
  const start = events.findLast((e) => e.type === 'handoff_started')
  if (!start) return null
  const mine = events.slice(events.indexOf(start)).filter((e) => e.id === start.id)
  const steps = HANDOFF_PHASES.map((phase) => {
    const own = mine.filter((e) => e.type === 'handoff_step' && e.phase === phase)
    const last = own.at(-1)
    return { phase, status: last?.status ?? 'pending', detail: last?.detail ?? null, startedAt: own[0]?.at ?? null, at: last?.at ?? null }
  })
  const end = mine.findLast((e) => e.type === 'handoff_concluded' || e.type === 'handoff_failed')
  const withSession = mine.findLast((e) => e.sessionId)
  const status = end ? (end.type === 'handoff_failed' ? 'failed' : 'concluded') : steps.some((s) => s.status === 'waiting') && !steps.some((s) => s.status === 'running') ? 'waiting' : 'running'
  return {
    id: start.id, from: start.from, to: start.to, reason: start.reason, rehearsal: start.rehearsal === true,
    silent: start.silent ?? null, // { harness, since }: who stopped showing signs of life
    ...(end?.type === 'handoff_failed' && end.outcome ? { outcome: end.outcome } : {}),
    status, steps, pct: Math.round((100 * steps.filter((s) => s.status === 'done').length) / steps.length),
    startedAt: start.at, endedAt: end?.at ?? null, error: end?.error ?? null, warnings: end?.warnings ?? [],
    sessionId: withSession?.sessionId ?? null, resume: withSession?.resume ?? null,
    videos: mine.filter((e) => e.type === 'handoff_video').map((e) => ({ path: e.path, reason: e.reason }))
  }
}

/* ---- Recording of the panel (TM-189) ---- */
export const RECORD_DEFAULTS = Object.freeze({ holdMs: 4000, deadlineMs: 15000, timeoutMs: 20000 })

const firstLine = (err) => String(err?.message || err).split('\n')[0]

/**
 * A `record` for runHandoff that films the Mesh view of a running panel, using Playwright
 * only if it is installed. `holdMs` keeps filming at the end, as the panel refreshes every 2 s.
 * `deadlineMs` bounds opening the page, and again holding and saving, so that a hung browser is
 * closed. It is shorter than runHandoff's default `recordTimeoutMs`.
 */
export function panelRecorder({ url, dir, load = () => import('playwright'), holdMs = RECORD_DEFAULTS.holdMs, deadlineMs = RECORD_DEFAULTS.deadlineMs, size = { width: 1280, height: 720 } }) {
  return async () => {
    const pw = await load()
    const browser = await (pw.chromium ?? pw.default.chromium).launch()
    try {
      const { context, page } = await bounded(deadlineMs, 'the browser', async () => {
        const context = await browser.newContext({ viewport: size, recordVideo: { dir, size } })
        const page = await context.newPage()
        const res = await page.goto(url).catch((err) => { throw openError(err) }) // the page opens on the Mesh view
        if (res && !res.ok()) throw new Error(`the panel answered ${res.status()}`)
        return { context, page }
      })
      const video = page.video()
      return {
        async stop() {
          try {
            return await bounded(deadlineMs, 'the browser', async () => {
              await page.waitForTimeout(holdMs)
              await context.close() // this writes the file
              return video.path()
            })
          } finally {
            await browser.close().catch(() => {})
          }
        }
      }
    } catch (err) {
      await browser.close().catch(() => {})
      throw err
    }
  }
}

// Playwright's message quotes the URL, which may hold a token or a password: keep only the code.
function openError(err) {
  const code = /net::ERR_[A-Z0-9_]+/.exec(String(err?.message))?.[0]
  return new Error(`the panel could not be opened${code ? ` (${code})` : ''}`)
}

async function startRecording(record, id, timeoutMs) {
  const starting = Promise.resolve().then(() => record({ id }))
  try {
    return { recorder: await bounded(timeoutMs, 'the recorder', () => starting) }
  } catch (err) {
    starting.then((late) => late.stop()).catch(() => {}) // one that starts too late is closed
    return { reason: firstLine(err) }
  }
}

/* ---- Silent coordinator (TM-188) ---- */
export const SILENCE_DEFAULTS = Object.freeze({ limitMs: 20 * 60000, longMs: 60 * 60000 })

/**
 * Whether the coordinator went silent. `seenAt` lists the times (ms) it showed
 * signs of life; with none the answer is 'unknown', never a guess. It is busy,
 * not silent, up to `busyUntil` (declared) plus the limit, or while a task of
 * its own started less than `longMs` ago. A declaration covers at most `longMs`.
 */
export function assessSilence({ harness, seenAt = [], busyUntil = null, tasks = [], now, ...opts }) {
  const o = { ...SILENCE_DEFAULTS, ...opts }
  const seen = seenAt.filter((t) => Number.isFinite(t) && t <= now)
  if (!harness || !seen.length) return { status: 'unknown', since: null }
  const since = Math.max(...seen)
  const declared = Number.isFinite(busyUntil) ? Math.min(busyUntil, since + o.longMs) : since
  if (now - since <= o.limitMs) return { status: 'alive', since }
  const working = now - Math.max(since, declared) <= o.limitMs ||
    tasks.some((t) => t.status === 'em_curso' && t.harness === harness && now - Date.parse(t.startedAt ?? t.started_at) < o.longMs)
  return { status: working ? 'busy' : 'silent', since }
}

/**
 * What to do about it. `handoff` is the latest projectHandoff(). It decides only.
 * Returns { withdraw: null|reason, to, start }: `to` is undefined to start
 * nothing, null when nobody can take over, else the harness. `events` keeps one
 * that went silent, or whose handoff failed or stalled, lately from being picked
 * again. Rehearsals are ignored.
 */
export function silenceStep({ silence, from, handoff = null, candidates = [], events = [], now, ...opts }) {
  const o = { ...HANDOFF_DEFAULTS, ...opts }
  const none = (withdraw = null) => ({ withdraw, to: undefined, start: null })
  const live = handoff?.rehearsal ? null : handoff
  const waiting = live?.status === 'waiting'
  const ours = waiting && live.reason === 'coordinator_silent'
  if (silence.status !== 'silent') return none(ours && silence.status !== 'unknown' ? 'coordinator_back' : null)
  // The start counts: a takeover with no step yet has not stalled.
  const lastStepAt = Math.max(Date.parse(live?.startedAt) || 0, ...(live?.steps ?? []).map((s) => Date.parse(s.at) || 0))
  const running = live?.status === 'running'
  if (running && now - lastStepAt < o.stalledMs) return none()
  // Nobody accepted in time: offer the role to someone else, if there is anyone.
  const expired = waiting && now - Date.parse(live.startedAt) >= o.passOverMs
  if (waiting && !expired) return none()
  const recent = (e) => now - Date.parse(e.at) < o.passOverMs
  const skip = new Set(events.filter((e) => e.type === 'handoff_started' && e.silent && recent(e)).map((e) => e.silent.harness))
  const targets = new Map(events.filter((e) => e.type === 'handoff_started' && !e.rehearsal).map((e) => [e.id, e.to]))
  for (const e of events) if (e.type === 'handoff_failed' && e.error !== 'Withdrawn: coordinator_back' && recent(e)) skip.add(targets.get(e.id))
  if (expired || running) skip.add(live.to)
  // A stalled one is closed even with nobody to follow it; an expired offer stays open until there is.
  const stalled = running ? 'stalled' : null
  const next = rankSuccessors(candidates.filter((c) => !skip.has(c.harness)), { ...o, from }).ranked[0]
  if (next) return { withdraw: expired ? 'not_accepted' : stalled, to: next.harness, start: next.start }
  // Say once per silence that nobody can take over.
  const said = live?.to === null && live.silent?.harness === from && Date.parse(live.silent.since) === silence.since
  return expired || said ? none() : { withdraw: stalled, to: null, start: null }
}

/* ---- Self-driving handoff (TM-187): pure decisions + injected side effects ---- */
export const AUTO_DEFAULTS = Object.freeze({ stallMs: 5 * 60000, maxNudges: 3, trialMs: 15 * 60000, pollMs: 15000, readMs: 60000 })

/** What the new session is told when opened. It carries facts only, no paths. */
export function buildBrief({ id, from, to, expected }) {
  return [
    `You are taking over as TurnMesh coordinator from ${from} (handoff ${id}). You are ${to}.`,
    expected.revision ? '1. Repeat every field of State, including revision, as one JSON object.' :
    '1. Reply with the current state as one JSON object: {"handoffId","lastSeq","nextAction","openTasks"}, copied from this brief.',
    `State: ${JSON.stringify({ handoffId: id, revision: expected.revision, lastSeq: expected.lastSeq, nextAction: expected.nextAction, openTasks: expected.openTasks })}`,
    'Open tasks can include accepted work awaiting publication or release. Verify each attempt, destination receipt and reservation before acting. Never repeat an effect on a timeout alone.',
    '2. Create your own recurring tick. Until the coordinator role is yours it prints STANDBY; once it is yours it runs one coordination cycle.',
    '3. Do not act as coordinator until the role moves to you.',
    '4. Once the role is yours, turn the outer loops back on and check that each one runs (turnmesh loop-health).',
    '5. From then on, run `turnmesh heartbeat <state-dir>` on every tick. Before a long task, add `--busy <minutes>`.'
  ].join('\n')
}

/** Index of the brace that closes the one at `start`, skipping strings, or -1. */
function closingBrace(text, start) {
  let depth = 0
  let quoted = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (quoted) {
      if (ch === '\\') i += 1
      else if (ch === '"') quoted = false
    } else if (ch === '"') quoted = true
    else if (ch === '{') depth += 1
    else if (ch === '}' && (depth -= 1) === 0) return i
  }
  return -1
}

/** Pulls the first JSON object out of a free-text reply, or null. */
export function parseAck(text) {
  const t = String(text ?? '')
  for (let a = t.indexOf('{'); a >= 0; a = t.indexOf('{', a + 1)) {
    const b = closingBrace(t, a)
    if (b < 0) continue
    try { return JSON.parse(t.slice(a, b + 1)) } catch { a = b }
  }
  return null
}

/**
 * Checklist for the new session. reply: { at, text?, ack?, tick: { registered, firedAt, own } } or null.
 * `since` is when we last spoke to it. Returns { status: 'passed'|'wait'|'nudge', missing, message }.
 * Drift (an answer that is wrong or incomplete) is nudged at once; silence only after stallMs.
 */
export function assessSession({ reply, expected, since, now, ...opts }) {
  const o = { ...AUTO_DEFAULTS, ...opts }
  const missing = []
  const ack = reply?.ack ?? parseAck(reply?.text)
  const v = verifyAck(ack, expected)
  if (!v.ok) missing.push(...(ack ? v.problems : ['state: reply the state as JSON']))
  const tick = reply?.tick
  if (!tick?.registered) missing.push('tick: create your own recurring tick')
  else if (!(tick.own === true && Number.isFinite(tick.firedAt) && tick.firedAt >= (opts.startedAt ?? 0))) missing.push('tick: it has not fired by itself yet')
  if (!missing.length) return { status: 'passed', missing, message: null }
  const answered = reply && reply.at > since
  const drift = answered && missing.some((m) => !m.startsWith('tick: it has not fired'))
  const stalled = now - since >= o.stallMs
  if (!drift && !stalled) return { status: 'wait', missing, message: null }
  return { status: 'nudge', missing, message: `${drift ? 'Your answer drifted' : 'No progress'}; still missing: ${missing.join('; ')}` }
}

/** The trial: the role moved, so the new coordinator must finish one cycle after `movedAt`. */
export function assessCycle({ reply, movedAt, now, trialMs = AUTO_DEFAULTS.trialMs }) {
  const c = reply?.cycle
  if (c && Number.isFinite(c.at) && c.at >= movedAt) {
    if (c.ok === true) return { status: 'done', detail: 'cycle completed' }
    if (c.ok === false) return { status: 'failed', detail: 'cycle reported errors' }
  }
  return now - movedAt >= trialMs ? { status: 'failed', detail: `no cycle within ${Math.round(trialMs / 60000)} min` } : { status: 'wait', detail: null }
}

/** Plain words for the user, once the role has really moved. */
export function userNotice({ to, sessionId, resume, stopped, problem = null }) {
  const old = problem ? `Old ticks and watchers NOT stopped (${problem}): stop them by hand.` : `Old ticks stopped: ${stopped?.ticks ?? 0}, watchers: ${stopped?.watchers ?? 0}.`
  return `Coordinator is now ${to}. Open session ${sessionId}${resume ? ` (${resume})` : ''}. ${old}`
}

/** Rejects when an injected call does not settle in time, so a hung one cannot hold the handoff. */
const bounded = (ms, what, work) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`${what} did not answer in ${ms} ms`)), ms)
  Promise.resolve().then(work).then(resolve, reject).finally(() => clearTimeout(timer))
})

/**
 * Isolated drills only. The host authenticates recipients and protects private ports.
 *   stageToken(sessionId, secret) -> true only after private staging.
 *   readState() -> { lastSeq, nextAction, openTasks }
 *   openSession({ harness, handoffId, prompt }) -> { sessionId, resume }
 *   sendMessage(sessionId, text)   readReply(sessionId) -> reply|null
 *   readLease() -> { current, token }
 *   moveLease({ current, token }, expected)  compare-and-swap: must throw, writing nothing,
 *     unless the lease still has the `current` and `token` of `expected`
 *   adoptToken(token)  gives the old coordinator its new fencing token after a rollback. Resolves only once
 *     that coordinator is using it; saved or queued is not enough. Must save the token first and keep
 *     delivering it after a rejection or timeout here, for as long as the lease holds it. Safe to repeat:
 *     one delivery per token, and a token the lease no longer holds must never replace a newer one
 *   stopOld(handoffId) -> { ticks, watchers }  safe to repeat
 *   now()   sleep(ms)
 * Until the switch step the old coordinator holds the lease; a rolled-back trial returns it.
 */
export function autoHandoffSteps({ id, from, to, deps, ...opts }) {
  const o = { ...AUTO_DEFAULTS, ...opts }
  let valid = false
  try {
    const authority = deps.authority
    if (typeof authority?.prepare === 'function' && deps.legacyUnverified !== true)
      return verifiedSteps({ id, from, to }, authority, deps, o)
    valid = authority === undefined && deps.legacyUnverified === true &&
      ['stageToken', 'adoptToken', 'readLease', 'moveLease'].every(k => typeof deps[k] === 'function')
  } catch { /* Private port lookups can themselves throw. */ }
  if (!valid) throw new Error('verified authority or explicit unverified drill and private delivery ports required')
  let expected, session
  const call = (what, work) => bounded(o.readMs, what, work)
  // A reply that cannot be read is no reply yet; the step's own limits decide.
  const readReply = () => call('readReply', () => deps.readReply(session.sessionId)).catch(() => null)
  const readLease = () => call('readLease', async () => {
    // Copy in both directions. Private ports may reuse objects or throw sensitive errors.
    const { current, token } = await deps.readLease() ?? {}
    return { current, token }
  }).catch(() => { throw new Error('private lease read failed') })
  const moveLease = (next, held) => call('moveLease', () => deps.moveLease(next, { ...held }))
    .catch(() => { throw new Error('lost CAS or uncertain write') })
  const heartbeat = (beat) => {
    let last = deps.now()
    return (detail, force = false) => {
      if (!force && deps.now() - last < HANDOFF_DEFAULTS.stalledMs / 3) return
      last = deps.now()
      beat(detail)
    }
  }
  // Falls back to a real timer, so a broken sleep cannot turn a retry into a busy loop.
  const pause = () => deps.sleep(o.pollMs).catch(() => new Promise((resolve) => setTimeout(resolve, o.pollMs)))

  /**
   * Undoes the move under a fresh token, so neither the successor nor a late write of the move can act.
   * Returning the lease has no limit. Waiting for the session does: `adoptToken` keeps delivering after that.
   */
  async function giveBack(before, alive, forward) {
    const token = randomUUID()
    let returnedAt = null
    for (;;) {
      try {
        const lease = await readLease()
        if (lease.token !== token) {
          const moved = lease.current === to && lease.token === forward
          const untouched = lease.current === before.current && lease.token === before.token
          if (!moved && !untouched) return `the role is with ${lease.current}, left as is`
          await moveLease({ current: from, token }, lease)
        }
        returnedAt ??= deps.now()
        await call('adoptToken', () => deps.adoptToken(token))
          .catch(() => { throw new Error('private return delivery failed') })
        return `${from} is back in charge`
      } catch (err) {
        // Once the lease is back, a session that never adopts it must not hold the next handoff up.
        if (returnedAt !== null && deps.now() - returnedAt >= o.trialMs) return `the role is with ${from}, whose session has not picked it up yet: ${err.message}`
        try { alive(`returning the role to ${from}, still failing: ${err.message}`) } catch { /* reporting never stops the rollback */ }
        await pause()
      }
    }
  }

  const steps = {
    async prepare() {
      const st = await deps.readState()
      expected = { handoffId: id, lastSeq: st.lastSeq, nextAction: st.nextAction, openTasks: st.openTasks ?? [] }
      return { detail: `state at seq ${expected.lastSeq}` }
    },
    async start() {
      session = undefined
      const opened = await deps.openSession({ harness: to, handoffId: id, prompt: buildBrief({ id, from, to, expected }) })
      const sessionId = opened?.sessionId
      if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('session opened without an id')
      session = { sessionId, resume: opened.resume }
      return { ...session, detail: `opened in ${to}` }
    },
    async verify(_, beat = () => {}) {
      const alive = heartbeat(beat)
      const startedAt = deps.now()
      let since = startedAt
      let nudges = 0
      for (;;) {
        const a = assessSession({ reply: await readReply(), expected, since, now: deps.now(), startedAt, ...o })
        if (a.status === 'passed') return { detail: `checked after ${nudges} message(s)` }
        if (a.status === 'wait') { alive('waiting for the new session'); await deps.sleep(o.pollMs); continue }
        if (nudges >= o.maxNudges) throw new Error(`gave up after ${nudges} message(s); ${from} stays in charge; missing: ${a.missing.join('; ')}`)
        await call('sendMessage', () => deps.sendMessage(session.sessionId, a.message))
        nudges += 1
        since = deps.now()
        alive(`sent message ${nudges}`, true)
      }
    },
    async switch(_, beat = () => {}) {
      const alive = heartbeat(beat)
      const recipient = session
      const before = await readLease()
      if (recoveryPending(before)) throw new Error('recovery grant cannot switch')
      if (!recipient || session !== recipient || before?.current !== from || before.token === id) throw new Error('handoff refused')
      const forward = randomUUID()
      // A synchronous port can block the timer until after it returns.
      const deadline = performance.now() + o.readMs
      const staged = await call('stageToken', () => deps.stageToken(recipient.sessionId, forward)).catch(() => false)
      if (staged !== true || session !== recipient || !Number.isFinite(deadline) || performance.now() >= deadline) throw new Error('private delivery failed')
      try {
        await moveLease({ current: to, token: forward }, before)
        const movedAt = deps.now() // after the write, so an earlier cycle cannot count
        for (;;) {
          let c = assessCycle({ reply: await readReply(), movedAt, now: deps.now(), trialMs: o.trialMs })
          if (c.status === 'done') {
            const lease = await readLease().catch(() => null)
            if (lease?.current === to && lease.token === forward) return { detail: c.detail }
            if (lease) throw new Error('the role was taken away during the trial')
            c = assessCycle({ reply: null, movedAt, now: deps.now(), trialMs: o.trialMs })
          }
          if (c.status === 'failed') throw new Error(c.detail)
          alive('waiting for the first cycle')
          await deps.sleep(o.pollMs)
        }
      } catch (err) {
        throw new Error(`${err.message}; ${await giveBack(before, alive, forward)}`)
      }
    },
    async drain() {
      let stopped, problem
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          stopped = await call('stopOld', () => deps.stopOld(id))
          problem = null
          break
        } catch (err) {
          problem = String(err?.message || err)
          await pause()
        }
      }
      const notice = userNotice({ to, sessionId: session.sessionId, resume: session.resume, stopped, problem })
      if (problem) throw new Error(notice)
      return { detail: notice }
    }
  }
  const owner = { id, from, to, busy: false, methods: HANDOFF_PHASES.map(phase => steps[phase]) }
  for (const phase of HANDOFF_PHASES) Object.defineProperty(steps[phase], automatic, { value: owner })
  return steps
}

// Keep private port exceptions, including getters, out of events and nudges.
class TransferFailure extends Error {
  constructor(outcome) {
    super('handoff ' + outcome)
    this.outcome = outcome
  }
}
const refuse = () => { throw new TransferFailure('refused') }
const uncertain = () => { throw new TransferFailure('uncertain') }
const text = v => typeof v === 'string' && !!v.trim()

function verifiedSteps(q, authority, deps, o) {
  const { id, from, to } = q
  const issued = new Set()
  let prepared, opening, accepted, installed, drained
  let generation = 0, ready = false, switching = false, passed = false
  const owner = { ...q, busy: false }
  function reset() {
    generation++
    prepared = opening = accepted = undefined
    ready = false
  }
  owner.reset = reset
  function check({ host, offer, retired }) {
    const ports = ['openSession', 'readReply', 'stopOld', 'now', 'sleep']
    if (o.maxNudges > 0) ports.push('sendMessage')
    const methods = ['moveLease', 'deliver', 'giveBack', 'ownership', 'grantId']
    if (deps.authority !== authority || typeof authority.prepare !== 'function' ||
        !ports.every(k => typeof deps[k] === 'function') ||
        !methods.every(k => typeof host[k] === 'function') ||
        ![id, from, to, retired.sessionId, retired.grantId, offer.revision].every(text) ||
        from === to || host.retired.sessionId !== retired.sessionId || host.retired.grantId !== retired.grantId ||
        offer.handoffId !== id || offer.nextAction !== 'resume_coordination' ||
        !Number.isSafeInteger(offer.lastSeq) || offer.lastSeq < 0 ||
        !Array.isArray(offer.openTasks) || !verifyAck(offer, offer).ok || !verifyAck(host.offer, offer).ok ||
        !Number.isFinite(o.readMs) || o.readMs <= 0 || !Number.isFinite(o.trialMs) || o.trialMs < 0) refuse()
  }
  function prepare() {
    const host = authority.prepare({ ...q })
    const { sessionId, grantId } = host.retired
    const next = { host, offer: structuredClone(host.offer), retired: Object.freeze({ sessionId, grantId }) }
    check(next)
    return next
  }
  // A synchronous port can delay the scheduler past its timer.
  async function call(work) {
    const end = performance.now() + o.readMs
    const result = await bounded(o.readMs, 'host', work)
    if (performance.now() >= end) uncertain()
    return result
  }
  const read = sid => call(async () => structuredClone(await deps.readReply(sid))).catch(() => null)
  function sync(work) {
    const end = performance.now() + o.readMs
    const result = work()
    if (result instanceof Promise) { result.catch(() => {}); uncertain() }
    if (performance.now() >= end) uncertain()
    return result
  }
  function current() {
    const { host } = installed
    const state = sync(() => host.ownership())
    if (state === 'superseded') throw new TransferFailure(state)
    if (state !== 'current' || host.grantId() !== installed.grantId) uncertain()
  }
  async function activate(host) {
    const state = await call(() => host.deliver())
    if (state === 'delivery_pending' || state === 'superseded') throw new TransferFailure(state)
    if (state !== 'delivered') uncertain()
  }
  async function trial(beat) {
    const { host, sessionId, grantId } = installed
    await activate(host)
    current()
    const start = deps.now()
    let last = start
    for (;;) {
      const reply = await read(sessionId)
      const now = deps.now()
      current()
      if (!Number.isFinite(last) || !Number.isFinite(now) || now < last) uncertain()
      const c = reply?.cycle
      const exact = c?.grantId === grantId && Number.isFinite(c.at) && c.at >= start && c.at <= now
      if (now - start <= o.trialMs && exact && c.ok === true) {
        passed = true
        return { detail: 'cycle completed' }
      }
      if (now - start >= o.trialMs || (exact && c.ok === false)) break
      last = now
      beat('waiting for the first cycle on this grant')
      await deps.sleep(o.pollMs)
    }
    const back = sync(() => host.giveBack())
    if (back === 'refused') throw new TransferFailure('return_pending')
    if (back === 'superseded') throw new TransferFailure(back)
    if (back !== 'committed') uncertain()
    await activate(host)
    throw new TransferFailure('returned')
  }
  async function stop() {
    try {
      const stopped = await call(() => { current(); return deps.stopOld(id, installed.retired) })
      if (stopped !== true && !(stopped && Object.keys(stopped).length === 2 &&
          ['ticks', 'watchers'].every(k => Object.hasOwn(stopped, k) && Number.isSafeInteger(stopped[k]) && stopped[k] >= 0))) uncertain()
    } finally { current() }
    return { detail: 'retired session stopped' }
  }
  const phases = {
    prepare() {
      if (switching) refuse()
      reset()
      prepared = prepare()
      ready = true
      return { detail: 'state at seq ' + prepared.offer.lastSeq }
    },
    async start() {
      if (switching || !ready) refuse()
      const next = prepared
      reset()
      const run = generation
      const attempt = next ?? prepare()
      check(attempt)
      const { offer, retired } = attempt
      if (issued.has(offer.revision)) refuse()
      issued.add(offer.revision)
      ready = true
      const prompt = buildBrief({ id, from, to, expected: offer })
      const { sessionId } = await call(() => deps.openSession({ harness: to, handoffId: id, prompt }))
      if (!text(sessionId) || sessionId === retired.sessionId || generation !== run) refuse()
      opening = { ...attempt, sessionId }
      return { sessionId, detail: 'opened in ' + to }
    },
    async verify(_, beat = () => {}) {
      accepted = undefined
      if (switching || !opening) refuse()
      const run = ++generation
      const { sessionId, offer } = opening
      const startedAt = deps.now()
      if (!Number.isFinite(startedAt)) refuse()
      let since = startedAt, nudges = 0
      for (;;) {
        if (run !== generation) refuse()
        const reply = await read(sessionId)
        const now = deps.now()
        if (run !== generation || !Number.isFinite(now) || now < since) refuse()
        const a = assessSession({ ...o, reply, expected: offer, since, now, startedAt })
        if (a.status === 'passed') {
          if (reply.tick.registered !== true || reply.tick.firedAt > now) refuse()
          accepted = reply.ack ?? parseAck(reply.text)
          return { detail: 'acknowledgement and tick checked' }
        }
        if (a.status === 'nudge') {
          if (nudges++ >= o.maxNudges) refuse()
          await call(() => deps.sendMessage(sessionId, 'Recheck the current offer and your own tick.'))
          since = now
        } else {
          beat('waiting for the new session')
          await deps.sleep(o.pollMs)
        }
      }
    },
    async switch(_, beat = () => {}) {
      if (switching || !accepted) refuse()
      const ack = accepted
      const attempt = opening
      reset()
      const { host, sessionId, retired } = attempt
      if (!Number.isFinite(deps.now())) refuse()
      check(attempt)
      switching = true
      const moved = sync(() => host.moveLease(ack, sessionId))
      if (moved === 'refused') { switching = false; refuse() }
      if (moved !== 'committed') uncertain()
      const grantId = host.grantId()
      if (!text(grantId) || grantId === retired.grantId) uncertain()
      installed = { host, sessionId, retired, grantId }
      return trial(beat)
    },
    drain() {
      if (!passed) refuse()
      current()
      return drained ??= stop()
    }
  }
  owner.finalCheck = current
  const steps = {}
  for (const phase of HANDOFF_PHASES) {
    steps[phase] = async (_, beat, runner) => {
      if (owner.busy && runner !== owner) refuse()
      if (!owner.busy) owner.next = undefined
      try { return await phases[phase](_, beat) }
      catch (e) {
        if (e instanceof TransferFailure) throw e
        if (switching) uncertain()
        refuse()
      }
    }
    Object.defineProperty(steps[phase], automatic, { value: owner })
  }
  owner.methods = HANDOFF_PHASES.map(phase => steps[phase])
  return steps
}
