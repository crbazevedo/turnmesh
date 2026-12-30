/**
 * Loads declarative `workflows/outer-loops.yaml` (`TM-091`) and plans
 * `workflows/proactive-cascade.yaml` (`TM-101`), without dependencies.
 */
import { readFileSync } from 'node:fs'
import { validateLoopFsm } from './loop-fsm.mjs'
import { parseYamlSubset } from './yaml-subset.mjs'

const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

export function parseOuterLoopsYaml(text) {
  const doc = parseYamlSubset(text)
  if (!isMap(doc)) throw new Error('expected a mapping with "loops"')
  const loops = {}
  for (const [id, loop] of Object.entries(doc.loops ?? {})) {
    if (loop !== null && !isMap(loop)) throw new Error(`loop "${id}" must be a mapping`)
    if (loop?.nodes && !(Array.isArray(loop.nodes) && loop.nodes.every(isMap))) throw new Error(`loop "${id}": nodes must be a list of mappings`)
    loops[id] = { id, intervalSec: 0, initial: null, ...loop, nodes: loop?.nodes ?? [] }
  }
  return { version: doc.version ?? null, kind: doc.kind ?? null, loops }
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
 * For program.yaml only id, kind and needs enter the plan. The participant
 * checks outputs, invalidations and the inspection table. A wave proves
 * neither completion of its reads nor permission for an effect.
 */
export function planProactiveCascade(yamlText) {
  let doc
  try { doc = parseYamlSubset(yamlText) } catch (err) { return { ok: false, code: 'INVALID_SCHEMA', ids: [], error: err.message } }
  const nodes = []
  for (const raw of Array.isArray(doc?.nodes) ? doc.nodes : []) {
    const id = isMap(raw) && raw.id != null ? String(raw.id) : null
    const needs = raw?.needs == null ? [] : [raw.needs].flat()
    if (!id || needs.some((dep) => dep === null || typeof dep === 'object')) return { ok: false, code: 'INVALID_SCHEMA', ids: id ? [id] : [] }
    nodes.push({ id, kind: raw.kind, needs: needs.map(String) })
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
