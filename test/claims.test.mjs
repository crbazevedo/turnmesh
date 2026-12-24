import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

/** What is wrong with a claims table, or an empty list. */
function claimProblems(markdown, readFile) {
  const rows = markdown.split('\n').filter((line) => line.startsWith('|')).slice(2)
  if (!rows.length) return ['no claims found']
  return rows.flatMap((row) => {
    const cells = row.split('|').slice(1, -1).map((cell) => cell.trim())
    const [claim, verdict, evidence, before] = cells
    if (cells.length !== 4) return [`not four columns: ${row}`]
    const problems = []
    if (!['kept', 'qualified', 'removed'].includes(verdict)) problems.push(`${claim}: unknown verdict "${verdict}"`)
    if (verdict !== 'kept' && !before) problems.push(`${claim}: does not say why it changed`)
    const cites = [...evidence.matchAll(/`([^`]+)` has `([^`]+)`/g)]
    // A citation written another way would otherwise go unchecked.
    if (!cites.length || cites.length !== evidence.split('` has `').length - 1) problems.push(`${claim}: evidence cannot be read`)
    for (const [, path, text] of cites) {
      let source = null
      try { source = readFile(path) } catch { problems.push(`${claim}: cited file is gone: ${path}`) }
      if (source !== null && !source.includes(text)) problems.push(`${claim}: ${path} no longer has: ${text}`)
    }
    return problems
  })
}

test('every claim in docs/claims.md cites a file and text that exist', () => {
  assert.deepEqual(claimProblems(read('docs/claims.md'), read), [])
})

test('a missing file, missing text or unread evidence is reported', () => {
  const table = (evidence) => `| Claim | Verdict | Evidence | Before |\n|---|---|---|---|\n| c | kept | ${evidence} | |`
  const readFile = (path) => {
    if (path !== 'a.mjs') throw new Error('ENOENT')
    return 'export const here = 1'
  }
  assert.deepEqual(claimProblems(table('`a.mjs` has `const here`'), readFile), [])
  for (const evidence of ['`gone.mjs` has `const here`', '`a.mjs` has `const there`', 'a.mjs', '`a.mjs` has `const here`; a.mjs` has `x`']) {
    assert.equal(claimProblems(table(evidence), readFile).length, 1, evidence)
  }
})
