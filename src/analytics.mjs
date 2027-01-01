/**
 * Pure delivery analytics for the live panel (TM-124).
 *
 * Every metric carries its sample size `n`. Below MIN_SAMPLES the value is
 * null and `measured` is false: a thin sample is reported as unknown.
 */
export const MIN_SAMPLES = 3
const HOUR = 3_600_000
const DAY = 24 * HOUR

const ms = (v) => {
  const t = typeof v === 'number' ? v : Date.parse(v ?? '')
  return Number.isFinite(t) ? t : null
}
// Minutes between two timestamps, or [] when either is missing or they are reversed.
const span = (from, to) => {
  const [a, b] = [ms(from), ms(to)]
  return a !== null && b !== null && b >= a ? [(b - a) / 60000] : []
}
const round = (v, digits = 1) => Number(v.toFixed(digits))
const metric = (n, compute) => n >= MIN_SAMPLES ? { value: compute(), n, measured: true } : { value: null, n, measured: false }

export function percentile(values, p) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const pos = (sorted.length - 1) * p
  const low = Math.floor(pos)
  return sorted[low] + (sorted[Math.ceil(pos)] - sorted[low]) * (pos - low)
}

const startOf = (p) => ms(p.started_at ?? p.startedAt)
const endOf = (p) => ms(p.finished_at ?? p.finishedAt ?? p.updated_at)

function buckets(now, hours, valueAt) {
  return Array.from({ length: hours }, (_, i) => {
    const from = now - (hours - i) * HOUR
    return { from: new Date(from).toISOString(), value: valueAt(from, from + HOUR) }
  })
}

function peakConcurrency(intervals, from, to) {
  const edges = []
  for (const [a, b] of intervals) {
    if (a < to && b > from) edges.push([Math.max(a, from), 1], [Math.min(b, to), -1])
  }
  edges.sort((x, y) => x[0] - y[0] || x[1] - y[1])
  let current = 0
  let peak = 0
  for (const [, delta] of edges) peak = Math.max(peak, current += delta)
  return peak
}

function shares(items) {
  const counts = Object.create(null)
  for (const p of items) if (p.harness) counts[p.harness] = (counts[p.harness] || 0) + 1
  const n = Object.values(counts).reduce((a, b) => a + b, 0)
  return { n, counts: { ...counts } }
}

// Use a full execution link in preference to mentions of other PRs in notes.
const githubPull = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?(?:[?#]\S*)?$/i
const validNumber = n => /^[1-9]\d*$/.test(String(n)) && Number.isSafeInteger(Number(n))
const identity = (repo, n) => validNumber(n) ? repo.toLowerCase() + '#' + n : null

function deliveryKey(story) {
  const link = story.execution?.prUrl
  if (link != null && link !== '') {
    if (typeof link !== 'string') return null
    const match = githubPull.exec(link.trim())
    if (match) return identity(match[1], match[2])
    if (!/^(?:(?:[\w-]+\/)?[\w.-]+(?:#|\/pull\/)|PR #)[1-9]\d*$/i.test(link.trim())) return null
  }
  const text = link || story.evidence
  if (typeof text !== 'string') return null
  const keys = new Set()
  // Isolate URLs so fragments and substrings cannot be mistaken for shorthand.
  const reference = /(?<![\w./#-])(?:((?:[\w-]+\/)?[\w.-]+)(?:#|\/pull\/)|PR #)([1-9]\d*)(?![\w/#-]|\.[\w#])/gi
  function collect(value, captionOf = undefined) {
    const notes = value.replace(/(?:[a-z][\w+.-]*:)?\/\/[^\s<>"')\]]+/gi, url => {
      const pull = githubPull.exec(url.replace(/[.,;:]+$/, ''))
      if (pull) {
        const key = identity(pull[1], pull[2])
        keys.add(captionOf === undefined || captionOf === key ? key : null)
      } else if (/\/pull\//i.test(url)) keys.add(null)
      return ' '
    })
    const remaining = notes.replace(reference, (_, repo, n) => {
      const key = identity(repo || 'turnmesh', n)
      if (captionOf === undefined) keys.add(key)
      else if (!captionOf || !captionOf.endsWith('#' + n) ||
        (repo && key !== captionOf && key !== captionOf.split('/').pop())) keys.add(null)
      return ' '
    })
    if (/(?:\bPR\s*#|[\w.-]#|\/pull\/)\d/i.test(remaining)) keys.add(null)
  }
  // Bind captions, including full URLs, to their own destination before reading prose.
  const plain = text.replace(/\[([^[\]]*)\]\s*\(([^)]*)\)/g, (_, label, target) => {
    const pull = githubPull.exec(target.trim())
    const full = pull && identity(pull[1], pull[2])
    collect(label, full)
    if (pull || /\/pull\//i.test(target)) keys.add(full)
    return ' '
  })
  if (/\[[^\]]*(?:#\d|\/pull\/)/i.test(plain)) return null
  collect(plain)
  // The same PR may occur as both a qualified link and its short caption.
  for (const key of keys) if (key?.includes('/')) keys.delete(key.split('/').pop())
  return keys.size === 1 ? [...keys][0] : null
}

/** Historical short label for display only. Never join on this projection. */
export function storyPrKey(story) {
  const short = deliveryKey(story)?.split('/').pop()
  // Free-form notes about unrelated repositories were never Core display labels.
  return short && (story.execution?.prUrl || /^(turnmesh|turnmesh-remote|recoturn)#/.test(short)) ? short : null
}

function mergeDates(prs) {
  const exact = new Map(), owners = new Map()
  for (const p of prs) {
    if (typeof p.repo !== 'string' || !/^(?:[\w-]+\/)?[\w.-]+$/.test(p.repo) ||
        !['number', 'string'].includes(typeof p.number)) continue
    const key = identity(p.repo, p.number)
    if (!key) continue
    const short = key.split('/').pop()
    const when = ms(p.mergedAt)
    if (exact.has(key) && exact.get(key) !== when) exact.set(key, null)
    else exact.set(key, when)
    if (owners.has(short) && owners.get(short) !== key) owners.set(short, null)
    else owners.set(short, key)
  }
  return story => {
    const key = deliveryKey(story)
    const full = key?.includes('/') ? key : owners.get(key)
    return exact.get(full) ?? ms(story.execution?.completedAt)
  }
}

export function computeAnalytics({ roadmap = {}, pointers = {}, prs = [], runs = [], rituals = [], ledger = [], now: rawNow = Date.now(), lowWatermark = 2 } = {}) {
  const now = ms(rawNow) ?? Date.now()
  const items = pointers.items || []
  const stories = (roadmap.stories || []).filter((s) => s.status !== 'arquivada')
  const merged = prs.filter((p) => ms(p.mergedAt) !== null && ms(p.mergedAt) <= now)

  // Flow
  const lead = merged.flatMap((p) => span(p.createdAt, p.mergedAt))
  const active = items.filter((p) => p.status === 'em_curso')
  const intervals = (list) => list.flatMap((p) => {
    const a = startOf(p)
    const b = p.status === 'em_curso' ? now : p.status === 'concluida' ? endOf(p) : null
    return a !== null && b !== null && b >= a ? [[a, b]] : []
  })
  const all = intervals(items)
  const cycle = Object.create(null)
  for (const p of items) {
    if (p.status !== 'concluida' || !p.harness) continue
    const took = span(startOf(p), endOf(p))
    if (took.length) (cycle[p.harness] ??= []).push(...took)
  }

  // Quality
  const concluded = runs.filter((r) => ['success', 'failure', 'timed_out', 'startup_failure'].includes(r.conclusion))
  const passed = concluded.filter((r) => r.conclusion === 'success')
  const durations = concluded.flatMap((r) => span(r.createdAt, r.updatedAt)).map((min) => min * 60)
  const counted = merged.filter((p) => Number.isFinite(p.commits))
  const bugs = stories.filter((s) => s.taskType === 'bug' || s.kind === 'bug' || /^(BUG|QA)-[0-9A-F]+$/i.test(s.id))

  // Roadmap
  const projectOf = (s) => (roadmap.workstreams || []).find((w) => w.id === s.workstreamId)?.project || 'turnmesh'
  const doneAt = mergeDates(merged)
  const done = stories.filter((s) => s.status === 'concluida')
  const dated = done.map((s) => ({ s, at: doneAt(s) })).filter((d) => d.at !== null).sort((a, b) => a.at - b.at)
  const recent = dated.filter((d) => d.at > now - DAY && d.at <= now)
  const perDay = metric(recent.length, () => recent.length)
  const etaDays = (left) => perDay.measured ? round(left / perDay.value, 2) : null
  const progress = (list) => {
    const finished = list.filter((s) => s.status === 'concluida').length
    return { done: finished, total: list.length, pct: list.length ? Math.floor((finished * 100) / list.length) : null }
  }
  // An archived or unknown dependency was never delivered, so it still blocks.
  const finishedIds = new Set(done.map((s) => s.id))
  const waitingOn = (s) => (s.dependsOn || []).filter((d) => !finishedIds.has(d))
  const blocking = {}
  for (const s of stories) if (s.status !== 'concluida') for (const d of waitingOn(s)) blocking[d] = (blocking[d] || 0) + 1
  const ready = stories.filter((s) => s.status === 'pronta' && !waitingOn(s).length).length
  const projects = [...new Set([...(roadmap.projects || []).map((p) => p.id), ...stories.map(projectOf)])]

  const last = (type) => rituals.filter((r) => r.type === type).map((r) => ms(r.at)).filter((t) => t !== null).sort((a, b) => b - a)[0] ?? null
  const iso = (t) => t === null ? null : new Date(t).toISOString()
  const actions = rituals.flatMap((r) => r.actions || [])
  const lastLimits = {}
  for (const e of ledger) {
    if (e.event === 'hit_limit' && !(ms(lastLimits[e.harness]?.at) > ms(e.at))) lastLimits[e.harness] = { at: e.at, resetAt: e.resetAt ?? null }
  }

  return {
    generatedAt: new Date(now).toISOString(),
    minSamples: MIN_SAMPLES,
    flow: {
      mergedPerHour24: buckets(now, 24, (a, b) => merged.filter((p) => ms(p.mergedAt) > a && ms(p.mergedAt) <= b).length),
      prLeadTimeMedianMin: metric(lead.length, () => round(percentile(lead, 0.5))),
      prLeadTimeP90Min: metric(lead.length, () => round(percentile(lead, 0.9))),
      cycleTimeMedianMin: Object.fromEntries(Object.entries(cycle).map(([h, v]) => [h, metric(v.length, () => round(percentile(v, 0.5)))])),
      wipNow: active.length,
      wipPerHour24: buckets(now, 24, (a, b) => peakConcurrency(all, a, b)),
      storiesLast24h: perDay
    },
    quality: {
      ciPassPct: metric(concluded.length, () => round((passed.length / concluded.length) * 100)),
      ciMedianSec: metric(durations.length, () => round(percentile(durations, 0.5))),
      singleCommitPrPct: metric(counted.length, () => round((counted.filter((p) => p.commits === 1).length / counted.length) * 100)),
      churn: { additions: merged.reduce((a, p) => a + (p.additions || 0), 0), deletions: merged.reduce((a, p) => a + (p.deletions || 0), 0), n: merged.length },
      bugs: { open: bugs.filter((s) => s.status !== 'concluida').length, closed: bugs.filter((s) => s.status === 'concluida').length }
    },
    harnesses: {
      last24h: shares(items.filter((p) => {
        const at = endOf(p) ?? startOf(p)
        return at !== null && at > now - DAY && at <= now
      })),
      allTime: shares(items),
      peakConcurrency24h: peakConcurrency(all, now - DAY, now),
      lastLimits
    },
    roadmap: {
      projects: Object.fromEntries(projects.map((id) => [id, progress(stories.filter((s) => projectOf(s) === id))])),
      milestones: (roadmap.milestones || []).map((m) => {
        const own = stories.filter((s) => s.milestoneId === m.id)
        const p = progress(own)
        const blocked = own.filter((s) => s.status === 'bloqueada').length
        // Pace cannot predict when a block lifts, so a blocked milestone has no forecast.
        return { id: m.id, title: m.title, ...p, blocked, etaDays: p.done === p.total || blocked ? null : etaDays(p.total - p.done) }
      }),
      burnup: Object.fromEntries(projects.map((id) => [id, dated.filter((d) => projectOf(d.s) === id).map((d, i) => ({ at: iso(d.at), done: i + 1 }))])),
      undatedDone: done.length - dated.length,
      backlog: { ready, lowWatermark, healthy: ready >= lowWatermark, days: etaDays(ready) },
      bottlenecks: Object.entries(blocking).map(([id, blocks]) => ({ id, blocks })).sort((a, b) => b.blocks - a.blocks || a.id.localeCompare(b.id))
    },
    rituals: {
      retros: rituals.filter((r) => r.type === 'retro').length,
      plannings: rituals.filter((r) => r.type === 'planning').length,
      lastRetroAt: iso(last('retro')),
      lastPlanningAt: iso(last('planning')),
      hoursSinceRetro: last('retro') === null ? null : round((now - last('retro')) / HOUR),
      actions: { open: actions.filter((a) => a.status === 'open').length, done: actions.filter((a) => a.status === 'done').length }
    }
  }
}
