/**
 * Zero-dependency YAML subset loader for declarative `workflows/outer-loops.yaml` (`TM-091`).
 * Supports mappings, `- ` list items, comments, and `string | number | boolean` scalars.
 */
import { readFileSync } from 'node:fs'
import { validateLoopFsm } from './loop-fsm.mjs'

function parseScalar(raw) {
  const s = raw.replace(/\s+#.*$/, '').trim()
  if (s === 'true') return true
  if (s === 'false') return false
  if (s === 'null') return null
  if (/^-?\d+$/.test(s)) return Number(s)
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim()
    return inner ? inner.split(',').map((item) => parseScalar(item)) : []
  }
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1)
  }
  return s
}

function splitKV(str) {
  const idx = str.indexOf(':')
  if (idx === -1) return null
  return [str.slice(0, idx).trim(), str.slice(idx + 1).trim()]
}

export function parseOuterLoopsYaml(text) {
  const doc = { version: null, kind: null, loops: {} }
  let currentLoop = null
  let currentNode = null

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length

    if (indent === 0) {
      const kv = splitKV(trimmed)
      if (!kv) continue
      const [k, v] = kv
      if (k === 'version') doc.version = parseScalar(v)
      else if (k === 'kind') doc.kind = parseScalar(v)
      currentLoop = null
      currentNode = null
    } else if (indent === 2 && trimmed.endsWith(':')) {
      const id = trimmed.slice(0, -1).trim()
      currentLoop = { id, intervalSec: 0, initial: null, nodes: [] }
      doc.loops[id] = currentLoop
      currentNode = null
    } else if (indent === 4 && currentLoop) {
      const kv = splitKV(trimmed)
      if (!kv) continue
      const [k, v] = kv
      if (k === 'nodes') currentNode = null
      else currentLoop[k] = parseScalar(v)
    } else if (indent === 6 && trimmed.startsWith('- ') && currentLoop) {
      const kv = splitKV(trimmed.slice(2))
      if (!kv) continue
      currentNode = { [kv[0]]: parseScalar(kv[1]) }
      currentLoop.nodes.push(currentNode)
    } else if (indent === 8 && currentNode) {
      const kv = splitKV(trimmed)
      if (!kv) continue
      currentNode[kv[0]] = parseScalar(kv[1])
    }
  }

  return doc
}

export function loadOuterLoopFsms(filePath) {
  const doc = parseOuterLoopsYaml(readFileSync(filePath, 'utf8'))
  const entries = Object.values(doc.loops || {})
  if (entries.length === 0) {
    throw new Error(`No outer loops found in ${filePath}`)
  }
  for (const fsm of entries) {
    const v = validateLoopFsm(fsm)
    if (!v.ok) {
      throw new Error(`Invalid outer-loop FSM "${fsm.id}" in ${filePath}: ${v.errors.join('; ')}`)
    }
  }
  return doc.loops
}

/**
 * Pure, synchronous, zero-dependency dry-run DAG validator & wave planner for
 * `workflows/proactive-cascade.yaml` (`TM-101`, Grok `gpt-6.3-astra` spec).
 */
export function planProactiveCascade(yamlText) {
  const nodes = []
  let inNodes = false
  let cur = null

  for (const rawLine of String(yamlText || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    if (indent === 0) {
      inNodes = trimmed === 'nodes:'
      cur = null
      continue
    }
    if (!inNodes) continue
    if (indent === 2 && trimmed.startsWith('- ')) {
      const kv = splitKV(trimmed.slice(2))
      if (!kv || kv[0] !== 'id') return { ok: false, code: 'INVALID_SCHEMA', ids: [] }
      cur = { id: parseScalar(kv[1]), kind: null, needs: [] }
      nodes.push(cur)
    } else if (indent === 4 && cur) {
      const kv = splitKV(trimmed)
      if (!kv) continue
      const [k, v] = kv
      if (k === 'kind') cur.kind = parseScalar(v)
      else if (k === 'archetype') cur.archetype = parseScalar(v)
      else if (k === 'experts') cur.experts = parseScalar(v)
      else if (k === 'needs') {
        const inner = v.replace(/^\[|\]$/g, '').trim()
        cur.needs = inner ? inner.split(',').map((s) => s.trim()).filter(Boolean) : []
      }
    }
  }

  if (nodes.length === 0) return { ok: false, code: 'INVALID_SCHEMA', ids: [] }

  const seen = new Set()
  for (const n of nodes) {
    if (!n.id || !['agentic', 'deterministic'].includes(n.kind)) {
      return { ok: false, code: 'INVALID_SCHEMA', ids: n.id ? [n.id] : [] }
    }
    if (seen.has(n.id)) return { ok: false, code: 'DUPLICATE_ID', ids: [n.id] }
    seen.add(n.id)
  }

  for (const n of nodes) {
    for (const dep of n.needs) {
      if (!seen.has(dep)) return { ok: false, code: 'MISSING_DEP', ids: [n.id, dep] }
    }
  }

  // Stable Kahn topological sort preserving declaration order within each wave
  const remaining = new Map(nodes.map((n) => [n.id, new Set(n.needs)]))
  const waves = []
  const order = []
  while (remaining.size > 0) {
    const wave = []
    for (const n of nodes) {
      if (remaining.has(n.id) && remaining.get(n.id).size === 0) {
        wave.push(n.id)
      }
    }
    if (wave.length === 0) {
      return { ok: false, code: 'CYCLE', ids: [...remaining.keys()] }
    }
    waves.push(wave)
    for (const id of wave) {
      order.push(id)
      remaining.delete(id)
    }
    for (const deps of remaining.values()) {
      for (const id of wave) deps.delete(id)
    }
  }

  return { ok: true, order, waves }
}
