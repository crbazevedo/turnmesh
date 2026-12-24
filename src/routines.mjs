import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const ROUTINE_LOOPS = Object.freeze(['bug_hunt', 'proactive_horizon', 'self_improve'])

const DEFAULT_CATALOG = fileURLToPath(new URL('../kb/routines.json', import.meta.url))
const DEFAULT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
const isText = (v) => typeof v === 'string' && v.trim() !== ''

const parseMs = (v) => (v instanceof Date ? v.getTime() : typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? Date.parse(v) : NaN)

/** Validates a routines.v1 catalog document and returns a list of problem messages. */
export function validateRoutines(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['routines document must be an object']
  const problems = []
  if (doc.schema !== undefined && doc.schema !== 'routines.v1') problems.push('schema must be routines.v1')
  if (!Array.isArray(doc.routines)) return [...problems, 'routines must be an array']

  const seenIds = new Set()
  const coveredLoops = new Set()
  doc.routines.forEach((r, i) => {
    const at = `routines[${i}]`
    if (!r || typeof r !== 'object' || Array.isArray(r)) return problems.push(`${at} must be an object`)
    if (!isText(r.id)) problems.push(`${at}.id must be non-blank text`)
    else if (seenIds.has(r.id)) problems.push(`duplicate routine id: ${r.id}`)
    else seenIds.add(r.id)
    if (!ROUTINE_LOOPS.includes(r.loop)) problems.push(`${at}.loop must be one of: ${ROUTINE_LOOPS.join(', ')}`)
    else coveredLoops.add(r.loop)
    for (const key of ['title', 'do', 'done']) {
      if (!isText(r[key])) problems.push(`${at}.${key} must be non-blank text`)
    }
    if (!Number.isInteger(r.weight) || r.weight < 1 || r.weight > 3) problems.push(`${at}.weight must be an integer from 1 to 3`)
    if (!Number.isInteger(r.maxMinutes) || r.maxMinutes < 5 || r.maxMinutes > 120) problems.push(`${at}.maxMinutes must be a whole number from 5 to 120`)
  })
  for (const loop of ROUTINE_LOOPS) {
    if (!coveredLoops.has(loop)) problems.push(`loop ${loop} has no routine`)
  }
  return problems
}

/** Loads and validates a routines catalog, defaulting to kb/routines.json next to the package. */
export function loadRoutines(path = DEFAULT_CATALOG) {
  let doc
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    throw new Error(`cannot load routines catalog (${path}): ${err.message}`)
  }
  const problems = validateRoutines(doc)
  if (problems.length) throw new Error(`invalid routines catalog (${path}): ${problems.join('; ')}`)
  return doc.routines
}

/**
 * Picks the next routine for a loop and project. A routine that has never run for any project goes first,
 * so the whole catalog is covered before repeating; then weighted turns within a sliding window.
 */
export function nextRoutine({ loop, project, runs = [], routines, windowMs = DEFAULT_WINDOW_MS, now } = {}) {
  const list = routines === undefined ? loadRoutines() : routines
  if (!Array.isArray(list)) return null
  const candidates = list.filter((r) => r?.loop === loop)
  if (!candidates.length) return null

  const nowMs = now === undefined ? Date.now() : (Number.isFinite(parseMs(now)) ? parseMs(now) : Date.now())
  const winMs = typeof windowMs === 'number' && Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : DEFAULT_WINDOW_MS
  const sinceMs = nowMs - winMs

  const entries = candidates.map((routine, index) => ({ routine, index, count: 0, lastAt: -Infinity, ran: false }))
  const byId = new Map(entries.map((e) => [e.routine.id, e]))

  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || typeof run !== 'object') continue
    if (run.loop !== undefined && run.loop !== loop) continue
    const entry = byId.get(run.routine)
    if (!entry) continue
    const atMs = parseMs(run.at)
    if (!Number.isFinite(atMs) || atMs > nowMs) continue
    entry.ran = true // by any project, however long ago
    if (run.project !== project) continue
    if (atMs > entry.lastAt) entry.lastAt = atMs
    if (atMs >= sinceMs) entry.count += 1
  }

  const fresh = entries.filter((e) => !e.ran)
  const pool = fresh.length ? fresh : entries
  let best = pool[0]
  for (let i = 1; i < pool.length; i += 1) {
    const cur = pool[i]
    const wCur = Number.isInteger(cur.routine.weight) && cur.routine.weight > 0 ? cur.routine.weight : 1
    const wBest = Number.isInteger(best.routine.weight) && best.routine.weight > 0 ? best.routine.weight : 1
    const diff = cur.count * wBest - best.count * wCur
    if (diff < 0 || (diff === 0 && (cur.lastAt < best.lastAt || (cur.lastAt === best.lastAt && cur.index < best.index)))) {
      best = cur
    }
  }
  return best.routine
}
