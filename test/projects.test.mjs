import test from 'node:test'
import assert from 'node:assert/strict'
import { projectByProject, validateRoadmap } from '../src/roadmap.mjs'
import { selectNextResearchProjects } from '../src/intake.mjs'

const DOC = {
  version: 1,
  projects: [
    { id: 'recoturn', name: 'ReCoTurn', priority: 'P1', criticality: 'high', color: '#d9a441' },
    { id: 'turnmesh', name: 'TurnMesh', priority: 'P0', criticality: 'critical', color: '#57b89c' },
    { id: 'oficina', name: 'Oficina Viva', priority: 'P2', criticality: 'normal', color: '#8c9eff' }
  ],
  workstreams: [
    { id: 'ws-tm', project: 'turnmesh', name: 'TM Core', order: 1 },
    { id: 'ws-rc', project: 'recoturn', name: 'RC SDK', order: 2 },
    { id: 'ws-of', project: 'oficina', name: 'Oficina UI', order: 3 }
  ],
  milestones: [
    { id: 'ms-tm', workstreamId: 'ws-tm', title: 'TM M1' },
    { id: 'ms-rc', workstreamId: 'ws-rc', title: 'RC M1' },
    { id: 'ms-of', workstreamId: 'ws-of', title: 'OF M1' }
  ],
  stories: [
    { id: 'T1', milestoneId: 'ms-tm', workstreamId: 'ws-tm', title: 'Done TM', status: 'concluida' },
    { id: 'R1', milestoneId: 'ms-rc', workstreamId: 'ws-rc', title: 'Active RC', status: 'em_curso' },
    { id: 'O1', milestoneId: 'ms-of', workstreamId: 'ws-of', title: 'Done OF', status: 'concluida' }
  ]
}

test('validateRoadmap validates first-class projects[] and projectByProject sorts by priority', () => {
  assert.equal(validateRoadmap(DOC).ok, true)
  const bad = { ...DOC, projects: [{ id: 'x', name: 'X', priority: 'P9' }] }
  assert.equal(validateRoadmap(bad).ok, false)

  const byProj = projectByProject(DOC)
  assert.deepEqual(byProj.map((p) => p.id), ['turnmesh', 'recoturn', 'oficina'])
  assert.equal(byProj[0].pct, 100)
  assert.equal(byProj[1].pct, 0)
  assert.equal(byProj[2].pct, 100)
})

test('selectNextResearchProjects picks empty projects in priority order for parallel research', () => {
  const storiesWithProject = [
    { id: 'T1', project: 'turnmesh', status: 'concluida' },
    { id: 'R1', project: 'recoturn', status: 'em_curso' },
    { id: 'O1', project: 'oficina', status: 'concluida' }
  ]
  const picks = selectNextResearchProjects(DOC.projects, storiesWithProject, { maxParallel: 2 })
  assert.deepEqual(picks.map((p) => p.id), ['turnmesh', 'oficina'])
})
