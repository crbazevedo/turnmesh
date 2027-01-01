import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

export function environment(platform, version) {
  const major = Number(version.split('.')[0])
  assert.ok(Number.isInteger(major) && major >= 20, 'requires Node >=20')
  return { platform, version, target: ['linux', 'darwin'].includes(platform) && [20, 22].includes(major) }
}

export function workload(seed) {
  let state = seed
  const draw = n => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return (state >>> 16) % n
  }
  return Array.from({ length: 64 }, () => ({
    work: 1 + draw(4), capacity: [draw(6), draw(6)], known: [draw(5) !== 0, draw(5) !== 0],
    outage: draw(4) === 0, delay: 1 + draw(3), loss: draw(16) === 0
  }))
}

const arms = ['static', 'reactive', 'aware']

export function simulate(tasks, arm, fallback) {
  assert.ok(arms.includes(arm))
  assert.equal(typeof fallback, 'boolean')
  const r = { arm, fallback, attempts: 0, refused: 0, unknown: 0, unknownProbes: 0, idle: 0,
    work: 0, completed: 0, unserved: 0, accepted: 0, held: 0, lost: 0, fallbacks: 0, reviewWait: 0 }
  const receipts = new Set()
  for (const [id, task] of tasks.entries()) {
    const { work, capacity, known, loss, outage, delay } = task
    const observed = capacity.map((v, i) => known[i] ? v : null)
    r.unknown += observed.filter(v => v === null).length
    let order = arm === 'static' ? [0] : [0, 1]
    if (arm === 'aware') {
      order = order.filter(i => observed[i] === null || observed[i] >= work)
        .sort((a, b) => (observed[b] ?? -1) - (observed[a] ?? -1))
    }
    if (!order.length) r.idle++
    const worker = order.find(i => {
      r.attempts++
      if (!known[i]) r.unknownProbes++
      if (capacity[i] >= work) return true
      r.refused++
      return false
    })
    if (worker === undefined) { r.unserved++; continue }
    assert.ok(work <= capacity[worker])
    r.completed++
    r.work += work
    if (loss) { r.lost++; continue }
    if (outage && !fallback) { r.held++; continue }
    if (outage) r.fallbacks++
    r.reviewWait += delay + (outage ? 2 : 0)
    assert.ok(!receipts.has(id))
    receipts.add(id)
    r.accepted++
  }
  assert.equal(r.completed, r.lost + r.held + r.accepted)
  assert.equal(r.completed + r.unserved, tasks.length)
  assert.ok(fallback || !r.fallbacks)
  r.ticks = r.attempts + r.work + r.idle + r.reviewWait
  r.per100 = r.ticks ? r.accepted * 100 / r.ticks : null
  r.unitsPerAcceptance = r.accepted ? (r.attempts + r.work + r.accepted) / r.accepted : null
  return r
}

export function report() {
  const host = { ...environment(process.platform, process.versions.node), architecture: process.arch }
  const rows = []
  for (const seed of [17, 193, 2027]) {
    const tasks = workload(seed)
    for (const fallback of [false, true]) for (const arm of arms)
      rows.push({ seed, ...simulate(tasks, arm, fallback) })
  }
  return { host, synthetic: true, provider: { measured: false, cost: null, utilization: null, quota: null }, rows }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) console.log(JSON.stringify(report()))
