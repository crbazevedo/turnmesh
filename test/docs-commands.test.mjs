import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyIntakeDecision, applyProposalToRoadmap } from '../src/intake.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (file) => readFileSync(join(root, file), 'utf8')
const docs = ['README.md', 'AGENTS.md', 'docs/architecture.md', 'docs/index.html', '.github/workflows/ci.yml',
  ...readdirSync(join(root, 'skills')).map((name) => `skills/${name}/SKILL.md`)]

test('every documented command, script and link exists', () => {
  const known = new Set([...read('src/cli.mjs').matchAll(/cmd === '([a-z-]+)'/g)].map((m) => m[1]))
  const { scripts } = JSON.parse(read('package.json'))
  let found = 0
  for (const file of docs) {
    const text = read(file)
    // Commands as typed: after the script path, or in code formatting after the program name.
    for (const [, name] of text.matchAll(/(?:src\/cli\.mjs|(?:`|<code>)turnmesh) +([a-z][a-z-]*)/g)) {
      found += 1
      assert.ok(known.has(name), `${file} documents an unknown command: ${name}`)
    }
    for (const [, name] of text.matchAll(/npm run (?:-s )?([a-z:-]+)/g)) assert.ok(scripts[name], `${file}: npm run ${name}`)
    for (const [, link] of text.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g)) assert.ok(existsSync(normalize(join(root, dirname(file), link))), `${file} links to a missing file: ${link}`)
  }
  assert.ok(found >= 15, `only ${found} commands found; the pattern no longer matches the documents`)
})

test('a deferred proposal keeps its details', () => {
  const proposal = { id: 'NEW', title: 'New', summary: 'why it matters', source: 'user', priority: 'P1' }
  const before = [{ id: 'M', title: 'M', priority: 'P1' }]
  const res = applyIntakeDecision(proposal, before, 'defer')
  assert.deepEqual(res.roadmap.map((m) => m.id), ['M'])
  assert.deepEqual([res.event.proposalId, res.event.proposal], ['NEW', proposal])
  const doc = JSON.parse(read('roadmap.json'))
  assert.deepEqual(applyProposalToRoadmap(doc, proposal, 'defer').event.proposal, proposal)
})
