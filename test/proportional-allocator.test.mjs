import test from 'node:test'
import assert from 'node:assert/strict'
import { allocateProjectSlots } from '../src/router.mjs'

test('allocateProjectSlots guarantees all 3 projects advance simultaneously weighted by priority', () => {
  const projects = [
    { id: 'turnmesh', priority: 'P1', weight: 2 },
    { id: 'recoturn', priority: 'P1', weight: 2 },
    { id: 'oficina', priority: 'P2', weight: 1 }
  ]

  // 8 slots: anti-starvation floor gives 1 each (3 used), 5 remaining split 2:2:1 -> +2/+2/+1 => 3/3/2
  const r8 = allocateProjectSlots(projects, 8)
  assert.deepEqual(r8, [
    { id: 'turnmesh', priority: 'P1', weight: 2, slots: 3 },
    { id: 'recoturn', priority: 'P1', weight: 2, slots: 3 },
    { id: 'oficina', priority: 'P2', weight: 1, slots: 2 }
  ])

  // 3 slots: every active project gets at least 1 slot (no starvation!)
  const r3 = allocateProjectSlots(projects, 3)
  assert.deepEqual(r3.map((x) => x.slots), [1, 1, 1])

  // 5 slots: floor 1 each (2 left), split 2:2:1 -> P1 projects get extra slots
  const r5 = allocateProjectSlots(projects, 5)
  assert.equal(r5.find((x) => x.id === 'turnmesh').slots, 2)
  assert.equal(r5.find((x) => x.id === 'recoturn').slots, 2)
  assert.equal(r5.find((x) => x.id === 'oficina').slots, 1)
})
