// Read-only, local counterfactual. No claim about real effort, global priority or admission.
import { readFileSync } from 'node:fs'
import { validateRoadmap } from '../../src/roadmap.mjs'

function requireThat(ok, message) {
  if (!ok) throw new Error(message)
}

function compare(doc, ids, assumed) {
  requireThat(validateRoadmap(doc).ok, 'invalid roadmap')
  const map = new Map(doc.stories.map(s => [s.id, s]))
  requireThat(ids.length >= 1 && ids.length <= 7, 'select 1 to 7 stories')
  const scope = [...ids, ...assumed]
  requireThat(new Set(scope).size === scope.length, 'overlapping or duplicate ids')
  const days = new Map([['S', 0.5], ['M', 1.5], ['L', 3]])
  const done = new Set(doc.stories.filter(s => s.status === 'concluida').map(s => s.id))
  const ready = id => (map.get(id).dependsOn || []).every(d => done.has(d))
  for (const id of scope) {
    const s = map.get(id)
    requireThat(s?.status === 'pronta' && s.priority && days.has(s.effort), 'need ready, sized, prioritized stories')
  }
  for (const id of assumed) done.add(id)
  requireThat(assumed.every(ready), 'assumptions lack prerequisites')
  const externalP0 = doc.stories.filter(s => s.priority === 'P0' && !scope.includes(s.id) && !done.has(s.id)).map(s => s.id).sort()
  const orders = []
  function visit(left, path, end, time) {
    if (!left.length) return orders.push({ ids: path, end })
    const choices = left.filter(ready)
    requireThat(choices.length, 'missing prerequisite outside the scenario')
    const urgent = choices.filter(id => map.get(id).priority === 'P0')
    for (const id of urgent.length ? urgent : choices) {
      const finish = time + days.get(map.get(id).effort)
      done.add(id)
      visit(left.filter(i => i !== id), [...path, id], { ...end, [id]: finish }, finish)
      done.delete(id)
    }
  }
  visit(ids.sort(), [], {}, 0)
  return { admitted: false, model: 'one isolated slot, effort days, ready P0 first within selection', assumed, externalP0, orders }
}

try {
  const [file, ids, assumptions] = process.argv.slice(2)
  requireThat(file && ids && process.argv.length <= 5, 'orders.mjs <roadmap|-> <ids> [assumed-complete-ids]')
  const doc = JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8'))
  console.log(JSON.stringify(compare(doc, ids.split(','), assumptions ? assumptions.split(',') : [])))
} catch (error) {
  console.error('scenario:', error instanceof SyntaxError ? 'invalid JSON' : error.message)
  process.exitCode = 2
}
