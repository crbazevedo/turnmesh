import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (file) => readFileSync(join(root, file), 'utf8')

test('the core does not depend on a memory folder', () => {
  for (const file of readdirSync(join(root, 'src'))) {
    assert.doesNotMatch(read(`src/${file}`), /obsidian|docs\/memory|examples\/memory|turnmesh-memory/i, `src/${file} knows about the optional memory folder`)
  }
})

test('every memory path in the docs exists and every example link resolves', () => {
  const doc = read('docs/memory.md')
  const headings = [...doc.matchAll(/^## (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-'))
  for (const [, anchor] of doc.matchAll(/\]\(#([^)]+)\)/g)) assert.ok(headings.includes(anchor), `docs/memory.md links to a missing section: ${anchor}`)
  let files = 0
  for (const kind of ['decisions', 'notes', 'cards']) {
    assert.ok(doc.includes(`\`${kind}/\``))
    for (const name of readdirSync(join(root, 'examples/memory', kind))) {
      files += 1
      const file = `examples/memory/${kind}/${name}`
      for (const [, link] of read(file).matchAll(/\]\(([^)]+)\)/g)) assert.ok(existsSync(join(root, dirname(file), link)), `${file} links to a missing file: ${link}`)
    }
  }
  assert.ok(files >= 3)
})

test('the example card answers what the contract asks', () => {
  const card = read('examples/memory/cards/add-login.md')
  for (const part of ['task: add-login', '**Goal:**', '**Done**', '**Next**', '**Blocked**', '**Files:**']) assert.ok(card.includes(part), part)
})
