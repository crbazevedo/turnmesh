/**
 * Automated coordinator handoff (TM-132).
 *
 * Forecast an outage from measured quota, pick the successor with the most
 * headroom, and move the lease only after the successor proves it holds the
 * current state. Until the switch step succeeds the old coordinator stays in
 * charge, so a failed handoff never leaves the mesh without one.
 */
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

/** The successor must repeat facts from the brief; any mismatch blocks the switch. */
export function verifyAck(ack, expected) {
  const problems = []
  for (const key of ['handoffId', 'lastSeq', 'nextAction']) {
    if (expected[key] === undefined) throw new Error(`expected.${key} is required`)
    if (ack?.[key] !== expected[key]) problems.push(`${key}: expected ${JSON.stringify(expected[key])}, got ${JSON.stringify(ack?.[key])}`)
  }
  const want = [...expected.openTasks].sort()
  const got = Array.isArray(ack?.openTasks) ? [...ack.openTasks].map(String).sort() : null
  if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`openTasks: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`)
  return { ok: problems.length === 0, problems }
}

/** Fences off a coordinator that lost the lease but is still running. */
export function assertLease(lease, token) {
  if (lease?.token && lease.token !== token) throw new Error(`lease held by ${lease.current}; this session may no longer change state`)
}

/**
 * Runs the phases in order, emitting one event per transition. `steps[phase]`
 * may return { detail, sessionId, resume, waiting }. `waiting` pauses for the
 * user; call again with `resumeAt: 'verify'` once a session accepts.
 */
export async function runHandoff({ id, from, to, reason, rehearsal = false, resumeAt = null, emit, steps }) {
  const startAt = resumeAt === null ? 0 : HANDOFF_PHASES.indexOf(resumeAt)
  if (startAt < 0 || (resumeAt !== null && startAt === 0)) throw new Error(`cannot resume at: ${resumeAt}`)
  for (const phase of HANDOFF_PHASES) if (typeof steps[phase] !== 'function') throw new Error(`missing step: ${phase}`)
  if (resumeAt === null) emit({ type: 'handoff_started', id, from, to, reason, rehearsal })
  else emit({ type: 'handoff_step', id, phase: HANDOFF_PHASES[startAt - 1], status: 'done', detail: 'accepted' })
  const facts = {}
  const warnings = []
  for (const phase of HANDOFF_PHASES.slice(startAt)) {
    emit({ type: 'handoff_step', id, phase, status: 'running' })
    let out
    try {
      out = (await steps[phase](facts)) || {}
    } catch (err) {
      const error = String(err?.message || err)
      emit({ type: 'handoff_step', id, phase, status: 'failed', detail: error })
      if (phase === 'drain') { warnings.push(error); continue } // the lease already moved; undoing it would create two coordinators
      emit({ type: 'handoff_failed', id, phase, error })
      return { status: 'failed', phase, error }
    }
    for (const key of ['sessionId', 'resume']) if (out[key]) facts[key] = out[key]
    emit({ type: 'handoff_step', id, phase, status: out.waiting ? 'waiting' : 'done', detail: out.detail ?? null, ...facts })
    if (out.waiting) return { status: 'waiting', phase, ...facts }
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
    status, steps, pct: Math.round((100 * steps.filter((s) => s.status === 'done').length) / steps.length),
    startedAt: start.at, endedAt: end?.at ?? null, error: end?.error ?? null, warnings: end?.warnings ?? [],
    sessionId: withSession?.sessionId ?? null, resume: withSession?.resume ?? null
  }
}
