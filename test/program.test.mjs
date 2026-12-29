import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { validateRoadmap, renderBacklogMarkdown, projectRoadmap } from '../src/roadmap.mjs'
import { planProactiveCascade } from '../src/workflow-loader.mjs'
import { parseYamlSubset } from '../src/yaml-subset.mjs'
import { diagnoseSymptom } from '../src/rca.mjs'
import { admitTask } from '../src/contract.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = f => readFileSync(root + f, 'utf8')
const doc = JSON.parse(read('roadmap.json'))
const project = doc.projects.find(p => p.id === 'turnmesh')
const byId = new Map(doc.stories.map(s => [s.id, s]))
const stages = ['bootstrap', 'goals', 'changes', 'next', 'plan', 'verify']
const base = 'skills/turnmesh-program/'
const workflow = 'workflows/program.yaml'
const spec = 'docs/specs/TMR-252.md'

test('inventory: open issue cut and existing milestone membership are reachable', () => {
  const program = project.program
  assert.equal(program.version, 1)
  const refs = new Set(program.goals.flatMap(g => g.intake || []))
  const url = 'https://github.com/' + project.repo + '/issues/'
  for (const story of doc.stories) {
    const m = doc.milestones.find(m => m.id === story.milestoneId)
    assert.equal(m.workstreamId, story.workstreamId)
    if (!story.id.startsWith('TMR-') || Number(story.id.slice(4)) > 255) continue
    const issue = Number(story.id.slice(4))
    assert.equal(story.evidence, url + issue)
    assert.ok(!refs.has(issue), story.id)
    refs.add(issue)
  }
  for (const id of [45,192,193,195,196,198,199,204,208,209,210,211,213,215,216,217,220,226,227,228,231,232,234,235,236,237,240,243,245,246,247,248,249,250,251,252,253,254,255]) assert.ok(refs.has(id), '#' + id)
})

function checkLinks({ goals, root }) {
  const nodes = new Map(goals.map(g => [g.id, g]))
  assert.equal(nodes.size, goals.length)
  const seen = new Set(), stack = new Set()
  function visit(id) {
    assert.ok(!stack.has(id), 'cycle')
    if (seen.has(id)) return
    const g = nodes.get(id)
    assert.ok(g?.proof?.trim(), id)
    stack.add(id)
    assert.ok(!(g.all && g.any))
    for (const s of g.stories || []) assert.ok(byId.has(s), s)
    for (const m of g.milestones || []) assert.ok(doc.milestones.some(v => v.id === m), m)
    for (const child of g.all || g.any || []) visit(child)
    seen.add(id)
    stack.delete(id)
  }
  visit(root)
  assert.equal(seen.size, nodes.size)
}

test('links: reject missing, cyclic and orphan goals and unknown contributions', () => {
  checkLinks(project.program)
  for (const patch of [{ all: ['absent'] }, { all: [project.program.root] }, { all: [] }, { stories: ['bad'] }]) {
    const p = structuredClone(project.program)
    Object.assign(p.goals.find(g => g.id === p.root), patch)
    assert.throws(() => checkLinks(p))
  }
})

test('projection: exact backlog and valid roadmap', () => {
  assert.deepEqual(validateRoadmap(doc).errors, [])
  assert.equal(renderBacklogMarkdown(doc), read('BACKLOG.md'))
})

test('cascade: require the direct predecessor even if declaration order masks a missing edge', () => {
  const yaml = read(workflow)
  const nodes = parseYamlSubset(yaml).nodes
  assert.deepEqual(planProactiveCascade(yaml).waves, stages.map(s => [s]))
  assert.deepEqual(nodes.map(n => n.needs), stages.map((_, i) => i ? [stages[i-1]] : []))
  assert.equal(nodes.find(n => n.id === 'plan').skill, 'turnmesh-program')
})

test('discovery: both entry points lead to one skill and existing safety rules', () => {
  for (const f of ['AGENTS.md','skills/turnmesh/SKILL.md']) assert.match(read(f), /turnmesh-program\/SKILL.md/)
  const skill = read(base + 'SKILL.md')
  for (const word of [...stages, workflow, 'orders.mjs', 'P0', 'remote-sdlc']) assert.ok(skill.includes(word), word)
  const section = read('docs/architecture.md').split('## Program decisions v1')[1]
  for (const ref of ['#managed-work-protocol-v1','#accountable-cases-v1','specs/TMR-252.md']) assert.ok(section.includes(ref))
})

const ids = ['TM-192','TM-193','TM-194','TM-195']
// Freeze the scenario so later reconciliation and size changes cannot rewrite the oracle.
const scenario = structuredClone(doc)
scenario.stories = [
  [190,'P0','M',[]],[191,'P0','M',[196]],[192,'P0','M',[191,194]],[193,'P0','M',[190,191,192,194,195]],
  [194,'P1','S',[191]],[195,'P1','S',[190]],[196,'P0','M',[]],[220,'P0','M',[]],
  ...[200,201,202,208].map(i => [i,'P1','S',[]])
].map(([n,priority,effort,deps]) => ({id:'TM-'+n, title:'Example '+n, priority, effort, kind:'docs',
  status:n === 196 ? 'concluida' : 'pronta', dependsOn:deps.map(d => 'TM-'+d),
  workstreamId:'ws-docs-ui', milestoneId:'ms-tm-first-run'}))
delete scenario.projects.find(p => p.id === 'turnmesh').program
const run = (selected, assume = ['TM-190','TM-191']) => JSON.parse(execFileSync(process.execPath,
  [base + 'orders.mjs', '-', selected.join(','), assume.join(',')], { cwd: root, input: JSON.stringify(scenario), stdio: ['pipe','pipe','pipe'] }))

test('orders: compare a serial scenario against an independent permutation oracle', () => {
  function perm(a) { return a.length ? a.flatMap(i => perm(a.filter(j => j !== i)).map(p => [i,...p])) : [[]] }
  const candidates = perm([192,193,194,195])
  assert.equal(candidates.length, 24)
  // 194 before 192, all before 193. Once 194 finishes, 192 preempts 195.
  const valid = candidates.filter(p => p[3] === 193 && p.indexOf(192) === p.indexOf(194) + 1)
  assert.equal(valid.length, 2)
  const result = run(ids)
  assert.deepEqual(result, run([...ids].reverse()))
  assert.deepEqual(result.orders.map(p => p.ids), valid.map(p => p.map(i => 'TM-' + i)))
  assert.deepEqual(result.orders.map(p => [p.end['TM-194'], p.end['TM-192'], p.end['TM-193']]), [[0.5,2,4],[1,2.5,4]])
  assert.ok(result.externalP0.includes('TM-220'))
  assert.equal(result.admitted, false)
  assert.equal(run(ids.filter(i => i !== 'TM-194'), ['TM-190','TM-191','TM-194']).orders.length, 1)
})

test('limits: bad scope, missing dependencies and over-budget searches stop', () => {
  for (const a of [[], ['TM-192'], ['unknown'], [...ids,ids[0]], ['TM-190'], [...ids,'TM-200','TM-201','TM-202','TM-208']]) {
    assert.throws(() => run(a), e => e.status === 2 && /scenario:/.test(String(e.stderr)))
  }
})

test('recovery: all bootstrap groups and six new symptoms have explicit follow-up', () => {
  const kb = JSON.parse(read('kb/failure-modes.json'))
  const matrix = read(spec).split('\n').filter(l => l.startsWith('| F'))
  for (let i = 1; i <= 24; i++) {
    const matches = matrix.filter(l => {
      const m = l.match(/^\| F(\d+)(?:–F(\d+))? /)
      return m && i >= +m[1] && i <= +(m[2] || m[1])
    })
    assert.equal(matches.length, 1)
    const line = matches[0]
    const [, id, criterion] = line.match(/(TMR-\d+) (C\d+)/)
    assert.ok(byId.get(id).contract.doneCriteria.some(c => c.id === criterion))
    for (const ref of line.match(/FM-[A-Z0-9-]+/g)) assert.ok(kb.modes.some(m => m.id === ref))
  }
  for (const word of ['order','source','priority','fit','value','proof']) {
    const id = 'FM-PROGRAM-' + word.toUpperCase()
    assert.ok(diagnoseSymptom({ symptom: 'program ' + word, kb }).matchedModes.some(m => m.id === id && m.autoRecover === false))
  }
})

test('slices: each accepted scope has defined criteria and test obligations', () => {
  for (const n of [251,252,253,254,255]) {
    const s = byId.get('TMR-' + n)
    assert.equal(admitTask({ ...s.contract, taskId: s.id }).action, 'admit')
    for (const f of [s.refinement.plannedSpec, ...s.refinement.plannedTests]) assert.ok(s.contract.writeScope.includes(f))
    if (s.refinement.pending) assert.ok(!projectRoadmap(doc).parallelizable.some(t => t.id === s.id))
  }
})
