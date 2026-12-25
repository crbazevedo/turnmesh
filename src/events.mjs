import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { ensureParent } from './atomic.mjs'

/**
 * Append-only event store with deterministic state projection (time-travel replay).
 */
export function appendEvent(logPath, event) {
  ensureParent(logPath)
  // Damaged lines still count, so a number is never handed out twice.
  const text = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  const seq = Math.max(text.split('\n').filter(Boolean).length, ...readEvents(logPath).slice(-1).map((e) => Number(e.seq) || 0)) + 1
  const record = {
    seq,
    at: event.at || new Date().toISOString(),
    ...event
  }
  // A writer that died mid-line leaves no newline; start a fresh line instead of joining it.
  const gap = text && !text.endsWith('\n') ? '\n' : ''
  appendFileSync(logPath, gap + JSON.stringify(record) + '\n', 'utf8')
  return record
}

export function readEvents(logPath, { upToSeq = null } = {}) {
  if (!existsSync(logPath)) return []
  const lines = readFileSync(logPath, 'utf8').split('\n').filter(Boolean)
  const out = []
  for (const line of lines) {
    let obj
    try { obj = JSON.parse(line) } catch { continue }
    if (upToSeq != null && obj.seq > upToSeq) break
    out.push(obj)
  }
  return out
}

/** Read-only diagnosis of a JSONL event log; deliberately separate from replay.
 * Reports physical lines without returning event content or parse errors.
 */
export function inspectEventLog(logPath) {
  let bytes
  try {
    bytes = readFileSync(logPath)
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'missing', ok: false, records: null, findings: [] }
    throw error
  }

  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const findings = []
  const firstLines = new Map()
  let previousSeq = null
  let records = 0
  for (let start = 0, line = 1; start < bytes.length; line += 1) {
    const lf = bytes.indexOf(0x0a, start)
    const terminated = lf !== -1
    const raw = bytes.subarray(start, terminated ? lf : bytes.length)
    start = terminated ? lf + 1 : bytes.length
    let text
    try {
      text = decoder.decode(raw)
    } catch {
      records += 1
      findings.push({ code: 'invalid_utf8', line })
      continue
    }
    if (/^[ \t\r]*$/.test(text)) continue
    records += 1
    let record
    try {
      record = JSON.parse(text)
    } catch {
      findings.push({ code: terminated ? 'malformed_json' : 'truncated_tail', line })
      continue
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      findings.push({ code: 'invalid_record', line })
      continue
    }
    if (typeof record.type !== 'string' || !record.type.trim()) {
      findings.push({ code: 'invalid_type', line })
    }
    const seq = record.seq
    if (!Number.isSafeInteger(seq) || seq <= 0) {
      findings.push({ code: 'invalid_sequence', line })
      continue
    }
    if (firstLines.has(seq)) {
      findings.push({ code: 'duplicate_sequence', line, seq, firstLine: firstLines.get(seq) })
    } else {
      firstLines.set(seq, line)
    }
    if (previousSeq !== null && seq < previousSeq) {
      findings.push({ code: 'out_of_order_sequence', line, seq, previousSeq })
    }
    previousSeq = seq
  }

  const ok = findings.length === 0
  return { status: !ok ? 'corrupt' : records === 0 ? 'empty' : 'clean', ok, records, findings }
}

/** A usage count, or null when it was not reported. Zero only when zero was reported. */
export function knownCount(value) {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
}

export function projectState(events) {
  const tasks = new Map()
  const availability = {}
  const stats = {} // key: `${harness}:${kind}` -> { done, failed, totalLatencyMs, totalTokens, tokensMeasured }
  const limits = []
  let coordinator = null

  const ensureStat = (harness, kind) => {
    const key = `${harness || 'unknown'}:${kind || 'default'}`
    if (!stats[key]) stats[key] = { harness: harness || 'unknown', kind: kind || 'default', done: 0, failed: 0, totalLatencyMs: 0, totalTokens: null, tokensMeasured: 0 }
    return stats[key]
  }

  for (const e of events) {
    switch (e.type) {
      case 'task_added':
        tasks.set(e.task.id, {
          status: 'pronta',
          attempts: 0,
          dependsOn: [],
          effort: 'M',
          ...e.task,
          homeHarness: e.task.homeHarness || e.task.harness || null,
          updatedAt: e.at
        })
        break
      case 'task_split': {
        const parent = tasks.get(e.parentId)
        if (parent) {
          parent.status = 'arquivada'
          parent.reason = 'split_into_chunks'
          parent.chunks = e.chunks.map((c) => c.id)
          parent.updatedAt = e.at
        }
        for (const chunk of e.chunks) {
          tasks.set(chunk.id, {
            status: 'pronta',
            attempts: 0,
            dependsOn: [],
            effort: 'S',
            ...chunk,
            parentId: e.parentId,
            homeHarness: chunk.homeHarness || chunk.harness || null,
            updatedAt: e.at
          })
        }
        break
      }
      case 'task_dispatched': {
        const t = tasks.get(e.taskId)
        if (!t) break
        t.status = 'em_curso'
        // The failure and transcript of an earlier attempt are not this one's.
        t.block = null
        t.failureKind = null
        t.runId = e.runId || null
        t.harness = e.harness
        t.borrowed = Boolean(t.homeHarness && e.harness !== t.homeHarness)
        t.attempts = (t.attempts || 0) + 1
        t.dispatchedAt = e.at
        t.updatedAt = e.at
        break
      }
      case 'task_completed': {
        const t = tasks.get(e.taskId)
        if (!t) break
        t.status = 'concluida'
        t.block = null
        t.evidence = e.evidence || t.evidence || null
        t.updatedAt = e.at
        const st = ensureStat(t.harness, t.kind)
        st.done += 1
        st.totalLatencyMs += Number(e.latencyMs || 0)
        // `totalTokens` covers only the `tokensMeasured` tasks that reported usage.
        const tokens = e.measured === false ? null : knownCount(e.tokens)
        if (tokens !== null) {
          st.totalTokens = (st.totalTokens ?? 0) + tokens
          st.tokensMeasured += 1
        }
        break
      }
      case 'task_failed': {
        const t = tasks.get(e.taskId)
        if (!t) break
        t.status = 'falhou'
        t.block = e.reason || 'unknown'
        t.failureKind = e.failureKind || null
        t.updatedAt = e.at
        const st = ensureStat(t.harness, t.kind)
        st.failed += 1
        break
      }
      case 'task_triaged': {
        const t = tasks.get(e.taskId)
        if (!t) break
        t.lastTriage = { category: e.category, action: e.action, at: e.at }
        if (e.toStatus) t.status = e.toStatus
        if (e.toStatus === 'concluida') t.block = null
        if (e.nextRetryAt) t.nextRetryAt = e.nextRetryAt
        t.updatedAt = e.at
        break
      }
      case 'task_status': {
        // A change the coordinator made by hand: blocked, waiting, reopened.
        const t = tasks.get(e.taskId)
        if (!t) break
        t.status = e.status
        t.block = e.reason || null
        t.failureKind = null
        if (e.harness) t.harness = e.harness
        t.updatedAt = e.at
        break
      }
      case 'harness_unavailable':
        availability[e.harness] = {
          available: false,
          until: e.until || null,
          reason: e.reason || 'rate_limit',
          at: e.at
        }
        if (e.reason === 'rate_limit') {
          const [tokens, messages] = e.measured === false ? [null, null] : [knownCount(e.window5hTokens), knownCount(e.window5hMessages)]
          limits.push({
            at: e.at,
            harness: e.harness,
            event: 'hit_limit',
            resetAt: e.until || null,
            window5hTokens: tokens,
            window5hMessages: messages,
            ...(tokens === null && messages === null && { measured: false })
          })
        }
        break
      case 'harness_available':
        availability[e.harness] = { available: true, until: null, reason: null, at: e.at }
        break
      case 'coordinator_handoff':
        coordinator = { current: e.to, from: e.from || null, reason: e.reason || null, at: e.at }
        break
      default:
        break
    }
  }

  return {
    lastSeq: events.length ? events[events.length - 1].seq : 0,
    coordinator,
    tasks: [...tasks.values()],
    availability,
    stats,
    limits
  }
}
