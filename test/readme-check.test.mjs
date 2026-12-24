import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkReadme } from '../src/readme-check.mjs'

test('checkReadme passes on TurnMesh README.md and catches bloat, ticket IDs, and test counts', () => {
  const live = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const ok = checkReadme(live)
  assert.equal(ok.ok, true, ok.errors.join('; '))
  assert.ok(ok.lineCount <= 120)

  const bad = checkReadme('# Title\nImplemented TM-099 with 91 tests.\n' + 'line\n'.repeat(125))
  assert.equal(bad.ok, false)
  assert.equal(bad.errors.length, 3)
})
