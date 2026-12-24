import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { orderTasksByProjectWeight } from './dispatch-policy.mjs'
import { computeWaveDigest } from './retro.mjs'

/**
 * First-class retros and plannings (`ritual.v1`, TM-123).
 *
 * `rituals/<id>.json` is the canonical record; RETROS.md is the readable log.
 */
const ID_RE = /^(retro|planning)-\d{3,}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
// Date.parse rolls 02-30 over to March, so the calendar day is checked separately.
const isIso = (v) => {
  if (typeof v !== 'string' || !ISO_RE.test(v) || !Number.isFinite(Date.parse(v))) return false
  const day = v.slice(0, 10)
  return new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day
}
const isText = (v) => typeof v === 'string' && v.trim() !== ''
const seqOf = (id) => id.split('-')[1]
const pad = (n) => String(n).padStart(3, '0')

export function isRitualId(id) {
  return typeof id === 'string' && ID_RE.test(id)
}

export function validateRitual(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, errors: ['ritual must be an object'] }
  const errors = []
  if (r.schema !== 'ritual.v1') errors.push('schema must be ritual.v1')
  if (!isRitualId(r.id)) errors.push('id must match retro-NNN or planning-NNN')
  if (!['retro', 'planning'].includes(r.type)) errors.push('type must be retro or planning')
  else if (isRitualId(r.id) && !r.id.startsWith(`${r.type}-`)) errors.push('id prefix must match type')
  if (!isText(r.title)) errors.push('title is required')
  if (!isIso(r.at)) errors.push('at must be an ISO timestamp')
  for (const key of ['from', 'to']) {
    const v = r.window?.[key]
    if (v != null && !isIso(v)) errors.push(`window.${key} must be an ISO timestamp or null`)
  }
  for (const key of ['wentWell', 'slipped', 'decisions']) {
    const v = r.sections?.[key]
    if (!Array.isArray(v) || !v.every(isText)) errors.push(`sections.${key} must be an array of text`)
  }
  if (r.type === 'retro' && !r.sections?.wentWell?.length && !r.sections?.slipped?.length) {
    errors.push('a retro needs at least one wentWell or slipped entry')
  }
  for (const key of ['projects', 'participants', 'risks']) {
    if (!Array.isArray(r[key]) || !r[key].every(isText)) errors.push(`${key} must be an array of text`)
  }
  if (!Array.isArray(r.actions)) errors.push('actions must be an array')
  else {
    const seen = new Set()
    r.actions.forEach((a, i) => {
      if (!isText(a?.id) || !isText(a?.text)) errors.push(`actions[${i}] needs id and text`)
      if (!['open', 'done'].includes(a?.status)) errors.push(`actions[${i}].status must be open or done`)
      if (seen.has(a?.id)) errors.push(`actions[${i}].id is duplicated`)
      seen.add(a?.id)
    })
  }
  if (!Array.isArray(r.committed)) errors.push('committed must be an array')
  else {
    if (r.type === 'retro' && r.committed.length) errors.push('only plannings commit stories')
    r.committed.forEach((c, i) => { if (!isText(c?.storyId)) errors.push(`committed[${i}].storyId is required`) })
  }
  return { ok: errors.length === 0, errors }
}

export function loadRituals(dir) {
  const rituals = []
  const warnings = []
  if (!existsSync(dir)) return { rituals, warnings }
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    let doc
    try { doc = JSON.parse(readFileSync(join(dir, file), 'utf8')) } catch (err) {
      warnings.push({ file, errors: [err.message] })
      continue
    }
    const { errors } = validateRitual(doc)
    if (!errors.length && file !== `${doc.id}.json`) errors.push('file name must match id')
    if (errors.length) warnings.push({ file, errors })
    else rituals.push(doc)
  }
  rituals.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id))
  return { rituals, warnings }
}

/**
 * Open retro actions that no story covers, oldest first.
 *
 * Records never change, so a later retro settles an earlier action by ending
 * its own action with a reference: "Move the lease (retro-007 A5)." A done
 * action closes the earlier one and an open one takes its place. Parentheses
 * holding anything else, as in "(see retro-007 A5)", are only a mention. A
 * `storyId` that is not in the roadmap does not count as a story.
 */
export function openActions(rituals, stories = []) {
  const planned = new Set(stories.map((s) => s?.id))
  const retros = rituals.filter((r) => r.type === 'retro').sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || Number(seqOf(a.id)) - Number(seqOf(b.id)))
  const open = new Map()
  for (const r of retros) {
    // Settle first: a retro can only refer to actions from the ones before it.
    for (const a of r.actions) {
      const group = /\(([^()]*)\)[.\s]*$/.exec(a.text)?.[1] ?? ''
      const refs = group.split(/[,&]/).map((ref) => ref.trim())
      if (refs.every((ref) => /^retro-\d{3,} \S+$/.test(ref))) refs.forEach((ref) => open.delete(ref))
    }
    for (const a of r.actions) {
      if (a.status === 'open') open.set(`${r.id} ${a.id}`, { retro: r.id, at: r.at, action: a.id, text: a.text, owner: a.owner ?? null, storyId: a.storyId ?? null })
    }
  }
  return [...open.values()].filter((a) => !planned.has(a.storyId))
}

export function nextRitualSeq(rituals, type) {
  return rituals.filter((r) => r.type === type).reduce((max, r) => Math.max(max, Number(seqOf(r.id))), 0) + 1
}

function build(type, seq, at, fields) {
  return {
    schema: 'ritual.v1',
    id: `${type}-${pad(seq)}`,
    type,
    title: `${type === 'retro' ? 'Retro' : 'Planning'} ${pad(seq)}`,
    at,
    window: { from: null, to: null, prs: [] },
    projects: [],
    participants: [],
    summary: '',
    actions: [],
    committed: [],
    risks: [],
    metrics: null,
    links: [],
    ...fields,
    sections: { wentWell: [], slipped: [], decisions: [], ...fields.sections }
  }
}

const HEADINGS = [
  [/^what went well/i, 'wentWell'],
  [/^what (slipped|hurt)/i, 'slipped'],
  [/^decisions/i, 'decisions'],
  [/^(action items|preventive actions)/i, 'actions']
]

/** Handles both `### Heading` retros and the nested `- **Heading:**` form. */
export function parseRetrosMarkdown(md) {
  md = String(md).replace(/\r\n/g, '\n')
  const heads = [...md.matchAll(/^## Retro (\d{3,})\b(.*)$/gm)]
  return heads.map((head, i) => {
    // The log may hold other entries, such as plannings, between two retros.
    const body = md.slice(head.index + head[0].length, heads[i + 1]?.index).split(/^## /m)[0]
    const date = /\d{4}-\d{2}-\d{2}/.exec(head[2])?.[0]
    if (!date) throw new Error(`Retro ${head[1]} has no date`)
    const name = /\((?!\d{4}-)(.+)\)\s*$/.exec(head[2])?.[1]
    const found = { wentWell: [], slipped: [], decisions: [], actions: [] }
    let current = null
    let done = false
    for (const line of body.split('\n')) {
      const heading = /^###\s+(.+)$/.exec(line)?.[1] ?? /^- \*\*([^*]+?):\*\*\s*$/.exec(line)?.[1]
      if (heading) {
        current = HEADINGS.find(([re]) => re.test(heading))?.[1] ?? null
        done = /implemented now/i.test(heading)
        continue
      }
      const item = /^\s*(?:-|\d+\.)\s+(.+)$/.exec(line)?.[1]
      if (!item || !current) continue
      found[current].push(current === 'actions'
        ? { id: `A${found.actions.length + 1}`, text: item, status: done ? 'done' : 'open', owner: null, storyId: null }
        : item)
    }
    if (!found.wentWell.length && !found.slipped.length) throw new Error(`Retro ${head[1]} has no recognizable sections`)
    return build('retro', Number(head[1]), `${date}T00:00:00.000Z`, {
      title: name ? `Retro ${head[1]}: ${name}` : `Retro ${head[1]}`,
      summary: `${found.wentWell.length} went well, ${found.slipped.length} slipped, ${found.actions.length} actions`,
      sections: { wentWell: found.wentWell, slipped: found.slipped, decisions: found.decisions },
      actions: found.actions
    })
  })
}

function digestMetrics(roadmap, at) {
  const { markdown, ...metrics } = computeWaveDigest(roadmap, { now: at })
  return metrics
}

const harnessesOf = (pointers, from, to) => [...new Set((pointers?.items || [])
  .filter((p) => {
    const t = Date.parse(p.finishedAt ?? p.finished_at ?? p.updated_at ?? '')
    return p.harness && p.status === 'concluida' && t > from && t <= to
  })
  .map((p) => p.harness))].sort()

/** Drafts facts only: invalid until a person or agent adds what went well or slipped. */
export function createRetro({ roadmap, pointers = null, prs = [], previous = null, now = new Date().toISOString(), seq = 1 }) {
  const from = previous ? Date.parse(previous.at) : -Infinity
  const to = Date.parse(now)
  const merged = prs
    .filter((p) => Date.parse(p.mergedAt) > from && Date.parse(p.mergedAt) <= to)
    .sort((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt))
  const refs = merged.map((p) => `${p.repo.split('/').pop()}#${p.number}`)
  return build('retro', seq, now, {
    window: { from: previous?.at ?? null, to: now, prs: refs },
    projects: [...new Set(merged.map((p) => p.repo.split('/').pop().toLowerCase()))].sort(),
    participants: harnessesOf(pointers, from, to),
    summary: `${merged.length} PRs merged${previous ? ` since ${previous.id}` : ''}`,
    metrics: digestMetrics(roadmap, now),
    links: merged.map((p, i) => ({ label: `${refs[i]} ${p.title}`, url: `https://github.com/${p.repo}/pull/${p.number}` }))
  })
}

/** Commits every ready story, interleaved by project weight. */
export function createPlanning({ roadmap, now = new Date().toISOString(), seq = 1, assignments = [] }) {
  const byId = new Map(roadmap.stories.map((s) => [s.id, s]))
  const projectOf = (s) => (roadmap.workstreams || []).find((w) => w.id === s.workstreamId)?.project || 'turnmesh'
  const weights = Object.fromEntries((roadmap.projects || []).map((p) => [p.id, p.weight ?? 1]))
  const ready = orderTasksByProjectWeight(
    roadmap.stories.filter((s) => s.status === 'pronta').map((s) => ({ ...s, project: projectOf(s) })), weights)
  const risks = []
  for (const s of ready) {
    const open = (s.dependsOn || []).filter((d) => byId.get(d)?.status !== 'concluida')
    if (open.length) risks.push(`${s.id} waits on ${open.join(', ')}`)
  }
  const projects = [...new Set(ready.map((s) => s.project))].sort()
  return build('planning', seq, now, {
    window: { from: now, to: null, prs: [] },
    projects,
    summary: `${ready.length} stories committed across ${projects.length} project${projects.length === 1 ? '' : 's'}`,
    committed: ready.map((s) => ({
      storyId: s.id,
      harness: assignments.find((a) => a.taskId === s.id)?.harness ?? s.assignment?.harness ?? null,
      effort: s.effort ?? null,
      priority: s.priority ?? null
    })),
    risks,
    metrics: digestMetrics(roadmap, now)
  })
}

/**
 * What `planning_rituals` should do now. A planning is due when a ready story
 * was never committed to one; a retro is due once the interval has passed and
 * work finished since the last one. Quiet hours need no retro. The pull request
 * that delivers a retro merges just after it, so one item alone is not new work.
 */
export function ritualsDue({ rituals = [], roadmap, prs = [], now = Date.now(), retroIntervalMs = 60 * 60 * 1000 }) {
  const due = []
  const latest = (type) => rituals.filter((r) => r.type === type).reduce((max, r) => Math.max(max, Date.parse(r.at)), -Infinity)
  const lastRetro = latest('retro')
  const inWindow = (iso) => { const t = Date.parse(iso ?? ''); return t > lastRetro && t <= now }
  // A story and its pull request are one piece of work.
  const finished = Math.max(prs.filter((p) => inWindow(p.mergedAt)).length, roadmap.stories.filter((s) => s.status === 'concluida' && inWindow(s.execution?.completedAt)).length)
  if (now - lastRetro >= retroIntervalMs && finished >= (lastRetro === -Infinity ? 1 : 2)) due.push({ type: 'retro', reason: `${finished} finished item${finished === 1 ? '' : 's'} not yet reviewed` })

  const committed = new Set(rituals.flatMap((r) => (r.type === 'planning' ? r.committed.map((c) => c.storyId) : [])))
  const fresh = roadmap.stories.filter((s) => s.status === 'pronta' && !committed.has(s.id)).map((s) => s.id)
  if (fresh.length) due.push({ type: 'planning', reason: `ready but never planned: ${fresh.join(', ')}`, stories: fresh })
  return due
}

export function renderRitualMarkdown(r) {
  const suffix = r.title.replace(/^(Retro|Planning) \d{3,}:?\s*/, '')
  const lines = [`## ${r.type === 'retro' ? 'Retro' : 'Planning'} ${seqOf(r.id)} — ${r.at.slice(0, 10)}${suffix ? ` (${suffix})` : ''}`]
  if (r.summary) lines.push(r.summary, '')
  const section = (title, items) => { if (items.length) lines.push(`### ${title}`, ...items.map((t) => `- ${t}`), '') }
  section('What went well', r.sections.wentWell)
  section('What slipped', r.sections.slipped)
  section('Decisions', r.sections.decisions)
  section('Committed', r.committed.map((c) => `${c.storyId}${c.harness ? ` @${c.harness}` : ''}`))
  section('Risks', r.risks)
  section('Preventive actions (implemented now)', r.actions.filter((a) => a.status === 'done').map((a) => a.text))
  section('Action items', r.actions.filter((a) => a.status === 'open').map((a) => a.text))
  return lines.join('\n').trimEnd() + '\n'
}
