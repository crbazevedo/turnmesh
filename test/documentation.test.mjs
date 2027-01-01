import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderBacklogMarkdown } from '../src/roadmap.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))
const prose = text => text.replace(/^(?:```|~~~)[\s\S]*?^(?:```|~~~)\s*$/gm, '')
const targets = text => [...prose(text).matchAll(/\]\(([^)\s]+)\)|\b(?:href|src)=["']([^"']+)["']/g)].map(m => m[1] || m[2])
const anchors = text => new Set([
  ...Array.from(prose(text).matchAll(/^#{1,6}\s+(.+)$/gm), m => m[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-')),
  ...Array.from(text.matchAll(/\b(?:id|name)=["']([^"']+)["']/g), m => m[1])
])
function broken(file, text) {
  return targets(text).filter(link => {
    if (/^(?:[a-z]+:|\/\/)/i.test(link) || link.includes('$' + '{')) return false
    const [path, fragment] = decodeURIComponent(link).split('#')
    const dest = path ? posix.join(posix.dirname(file), path.split('?')[0]) : file
    if (!tracked.has(dest)) return ![...tracked].some(f => f.startsWith(dest.replace(/\/$/, '') + '/'))
    return fragment && /\.(md|html)$/.test(dest) && !anchors(read(dest)).has(fragment)
  })
}

test('C1: README points to the index, the optional extension and every entry guide', () => {
  const entry = read('README.md')
  assert.ok(targets(entry).includes('docs/README.md'))
  assert.ok(targets(entry).includes('https://github.com/crbazevedo/turnmesh-remote'))
  const index = targets(read('docs/README.md'))
  for (const file of tracked) {
    if (/^docs\/[^/]+\.md$/.test(file) && file !== 'docs/README.md')
      assert.ok(index.includes(file.slice(5)), file)
  }
  // Research stories can add a report inside their existing directory-only scope.
  for (const dest of ['specs/', 'research/', '../AGENTS.md', '../CHANGELOG.md', '../RETROS.md', '../rituals/'])
    assert.ok(index.includes(dest), dest)
})

test('C2: static local links and named anchors resolve in tracked documentation', () => {
  for (const file of tracked) {
    if (file.endsWith('.md') || file === 'docs/index.html')
      assert.deepEqual(broken(file, read(file)), [], file)
  }
  assert.deepEqual(broken('README.md', '[bad](docs/missing-guide.md) [bad](#nonexistent-heading) [ok](#turnmesh)'),
    ['docs/missing-guide.md', '#nonexistent-heading'])
  assert.equal(read('BACKLOG.md'), renderBacklogMarkdown(JSON.parse(read('roadmap.json'))))
})

test('C3: date the historical rehearsal and separate current development from the release', () => {
  const pilot = read('docs/panel-pilot.md')
  assert.match(pilot, /2026-12-31/)
  assert.match(pilot, /80a143fd9da75c774b329abf9e20d2b6e26845b8/)
  const current = read('CHANGELOG.md').split('## Unreleased')[1].split('\n## ')[0]
  for (const term of ['panel', 'recovery', 'coordination']) assert.ok(current.includes(term), term)
  assert.doesNotMatch(read('EDITORIAL.md'), /recoturn/i)
  assert.match(read('RETROS.md').split('## Retro 001')[0], /historical/i)
})
