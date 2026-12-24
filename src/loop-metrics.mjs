/**
 * Loop metrics: outer vs inner time share, backlog fill, and always-on uptime.
 * Pure functions over events and backlog samples; unmeasured stays null.
 */

const ms = (v) => {
  const t = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Date.parse(v) : v instanceof Date ? v.getTime() : NaN
  return Number.isFinite(t) ? t : null
}

const min = (durMs) => Math.round(durMs / 60000)
const mean = (nums) => nums.reduce((a, b) => a + b, 0) / nums.length
const isCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const closesTask = (e) => e.type === 'task_completed' || (e.type === 'task_status' && e.status !== 'em_curso')

function measureTime(validEvents, winStart, nowMs) {
  const kinds = new Map()
  const open = new Map()
  const spans = []
  const close = (id, to) => {
    const from = open.get(id)
    if (from !== undefined) {
      spans.push({ taskId: id, from, to })
      open.delete(id)
    }
  }
  for (const { event: e, at } of validEvents) {
    if (e.type === 'task_added' && e.task?.id != null) kinds.set(e.task.id, e.task.kind)
    else if (e.type === 'task_dispatched' && e.taskId != null) { close(e.taskId, at); open.set(e.taskId, at) }
    else if (closesTask(e) && e.taskId != null) close(e.taskId, at)
  }
  for (const id of [...open.keys()]) close(id, nowMs)

  let outerMs = 0
  let innerMs = 0
  for (const s of spans) {
    const dur = Math.min(s.to, nowMs) - Math.max(s.from, winStart)
    if (dur <= 0) continue
    if (kinds.get(s.taskId) === 'discovery') outerMs += dur
    else innerMs += dur
  }
  const totalMs = outerMs + innerMs
  return {
    outerMinutes: min(outerMs),
    innerMinutes: min(innerMs),
    outerShare: totalMs > 0 ? outerMs / totalMs : null,
    ratio: innerMs > 0 ? outerMs / innerMs : null
  }
}

function measureBacklog(samples, projects, target, winStart, nowMs) {
  const valid = (Array.isArray(samples) ? samples : [])
    .map((s) => ({ sample: s, at: ms(s?.at) }))
    .filter((x) => x.at !== null && x.at >= winStart && x.at <= nowMs)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.sample)

  const list = projects.length
    ? [...new Set(projects)]
    : [...new Set(valid.flatMap((s) => (s?.ready && typeof s.ready === 'object' ? Object.keys(s.ready) : [])))]

  const validTarget = typeof target === 'number' && Number.isFinite(target) && target > 0
  const fill = (ready) => (validTarget ? Math.round(Math.min(1, ready / target) * 100) : null)
  const readProject = (s, p) => (s?.ready && typeof s.ready === 'object' && Object.hasOwn(s.ready, p) && isCount(s.ready[p]) ? s.ready[p] : null)

  const latest = valid.at(-1) ?? null
  const out = {}
  for (const p of list) {
    const r = latest ? readProject(latest, p) : null
    const fills = valid.map((s) => readProject(s, p)).filter((v) => v !== null).map(fill).filter((v) => v !== null)
    out[p] = {
      ready: r,
      fillPct: r !== null ? fill(r) : null,
      avgFillPct: fills.length ? Math.round(mean(fills)) : null
    }
  }

  const sampleOveralls = valid.map((s) => {
    const measured = list.map((p) => readProject(s, p)).filter((v) => v !== null)
    if (!measured.length) return null
    const fills = measured.map(fill).filter((v) => v !== null)
    return { ready: measured.reduce((a, b) => a + b, 0), fill: fills.length ? mean(fills) : null }
  }).filter(Boolean)

  const latestMeasured = latest ? list.map((p) => readProject(latest, p)).filter((v) => v !== null) : []
  const latestFills = latestMeasured.map(fill).filter((v) => v !== null)
  const windowFills = sampleOveralls.map((x) => x.fill).filter((v) => v !== null)
  out.overall = {
    ready: latestMeasured.length ? latestMeasured.reduce((a, b) => a + b, 0) : null,
    fillPct: latestFills.length ? Math.round(mean(latestFills)) : null,
    avgFillPct: windowFills.length ? Math.round(mean(windowFills)) : null
  }
  return out
}

function measureAlwaysOn(validEvents, stopMs, hardStopMs, nowMs) {
  if (!validEvents.length) {
    return { currentRunMinutes: null, longestRunMinutes: null, lastStopAt: null, lastStopMinutes: null, stops: 0 }
  }
  const open = new Set()
  let runStart = validEvents[0].at
  let longestMs = 0
  let stops = 0
  let lastStopAt = null
  let lastStopMs = null

  for (let i = 0; i < validEvents.length; i += 1) {
    const { event: e, at: from } = validEvents[i]
    if (e.type === 'task_dispatched' && e.taskId != null) open.add(e.taskId)
    else if (closesTask(e) && e.taskId != null) open.delete(e.taskId)

    const to = i + 1 < validEvents.length ? validEvents[i + 1].at : nowMs
    const gap = to - from
    if (gap > hardStopMs || (open.size === 0 && gap > stopMs)) {
      longestMs = Math.max(longestMs, from - runStart)
      stops += 1
      lastStopAt = new Date(from).toISOString()
      lastStopMs = gap
      runStart = to
    }
  }
  const currentRunMs = nowMs - runStart
  longestMs = Math.max(longestMs, currentRunMs)
  return {
    currentRunMinutes: min(currentRunMs),
    longestRunMinutes: min(longestMs),
    lastStopAt,
    lastStopMinutes: lastStopMs === null ? null : min(lastStopMs),
    stops
  }
}

/** Measures outer vs inner loop time, backlog fill across projects, and always-on uptime. */
export function measureLoops({
  events = [],
  samples = [],
  projects = [],
  target = 2,
  windowMs = 24 * 3600000,
  stopMs = 20 * 60000,
  hardStopMs = 60 * 60000,
  now = Date.now()
} = {}) {
  const nowMs = ms(now) ?? Date.now()
  const winStart = nowMs - windowMs
  const validEvents = (Array.isArray(events) ? events : [])
    .filter((e) => e && typeof e === 'object')
    .map((event) => ({ event, at: ms(event.at) }))
    .filter((x) => x.at !== null && x.at <= nowMs)
    .sort((a, b) => a.at - b.at)

  return {
    time: measureTime(validEvents, winStart, nowMs),
    backlog: measureBacklog(samples, Array.isArray(projects) ? projects : [], target, winStart, nowMs),
    alwaysOn: measureAlwaysOn(validEvents, stopMs, hardStopMs, nowMs)
  }
}
