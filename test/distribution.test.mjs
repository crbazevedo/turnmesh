import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')

test('C1 compare every packed path and C2 run the extracted package offline', t => {
  const temp = mkdtempSync(join(tmpdir(), 'tm distribution '))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const cwd = join(temp, 'copy')
  for (const name of files) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    copyFileSync(join(root, name), join(cwd, name))
  }
  // Synthetic material includes otherwise valid filenames in unexpected locations.
  for (const name of ['.turnmesh/events.jsonl', 'tasks.json', '.env.local', 'last-owner.json', 'trace.log',
    'private.md', 'notes.json', 'kb/private.json', 'src/jobs/test.mjs', 'panel/settings.json',
    'rituals/local.json', 'examples/secret.json', 'docs/.turnmesh/notes.md', 'skills/local/notes.md']) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    writeFileSync(join(cwd, name), 'synthetic')
  }
  const [pkg] = JSON.parse(execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', temp],
    { cwd, encoding: 'utf8', timeout: 30000 }))
  const expected = files.filter(name => /^(src\/[^/]+\.mjs|kb\/[^/]+\.json|panel\/index\.html|workflows\/[^/]+\.yaml|skills\/[^/]+\/(SKILL\.md|[^/]+\.mjs)|rituals\/[^/]+\.json)$/.test(name)
    || /^docs\/(?:specs\/|research\/)?[^/]+\.md$/.test(name)
    || /^examples\/memory\/[^/]+\/[^/]+\.md$/.test(name)
    || ['AGENTS.md', 'BACKLOG.md', 'CHANGELOG.md', 'EDITORIAL.md', 'LICENSE', 'README.md', 'RETROS.md',
      'package.json', 'roadmap.json', 'workflow.example.yaml', 'docs/index.html', 'docs/estilo.css',
      'docs/assets/panel-sample.png', 'examples/tasks.json', 'examples/record-handoff.mjs',
      'test/package-smoke.test.mjs'].includes(name))
  assert.deepEqual(pkg.files.map(f => f.path).sort(), expected.sort())
  assert.ok(JSON.parse(read('package.json')).files.length)
  execFileSync('tar', ['-xzf', join(temp, pkg.filename), '-C', temp])
  const unpacked = join(temp, 'package')
  assert.ok(existsSync(join(unpacked, 'test/package-smoke.test.mjs')))
  const result = execFileSync(process.execPath, ['--test', 'test/package-smoke.test.mjs'],
    { cwd: unpacked, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: temp }, timeout: 60000 })
  assert.match(result, /pass [12]\b/)
})

test('C3 the guide separates a checkout, an offline package test and release authority', () => {
  const guide = read('docs/distribution.md')
  for (const term of ['npm pack', '--offline', '--ignore-scripts', 'checkout', 'release', 'examples/tasks.json'])
    assert.ok(guide.includes(term), term)
  for (const path of ['distribution.md', 'research/harness-capabilities.md'])
    assert.ok(read('docs/README.md').includes('](' + path + ')'), path)
  assert.ok(read('CHANGELOG.md').split('## v')[0].includes('docs/distribution.md'))
})
