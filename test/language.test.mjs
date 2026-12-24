// The repository is written in US English. This scan finds Portuguese that slipped back in.
// The Portuguese words and letters in this file are the detector itself.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

const LETTERS = /[àáâãçéêíóôõú]/iu
// Words that are not English, for Portuguese written without accents. Stored status identifiers are not listed.
const WORDS = /(?<![\p{L}\p{N}])(?:nao|uma|para|quando|tambem|voce|porque|sempre|ainda|agora|depois|sobre|pelo|pela|isso|esse|tarefas?|arquivos?|projeto|usuario|pedido|falhas?|parada|saiu|resposta|fila|passos|protocolo|estude|verifique|quebra)(?![\p{L}\p{N}])/iu

// Folders that are not scanned: not part of the repository, or allowed for now.
const SKIP_DIRS = new Set(['.git', '.claude', 'node_modules', 'jobs', 'reports',
  'docs' // allowed for now: the website is being edited separately
])
const SKIP_FILES = new Set([
  'roadmap.json', // allowed for now: story records are being edited separately
  'README.md', // allowed for now: documentation being edited separately
  'test/language.test.mjs', // holds the word list
  // Local state that git ignores.
  'pointers.json', 'queue.json', 'assignments.json'
])
const TEXT = /(?:\.(?:md|mjs|cjs|js|json|ya?ml|html|css|txt)|(?:^|\/)\.gitignore)$/
const IGNORED_STATE = /(?:^|\/)last-[^/]*\.json$/

// Allowed in any file: names of people and places, and identifiers that code compares.
// Add a name here, spelled exactly, if it is flagged by mistake.
const ALLOWED_ANYWHERE = [
  'diagnostico-de-falhas' // skill identifier
]
// Allowed in one file only, with the reason.
const ALLOWED_IN = {
  'src/triage.mjs': { why: 'rules that match Portuguese input', strings: ['substitu[ií]da', 'c[oó]digo', 'sem resposta final|parada desde|parada em', 'saiu com'] },
  'kb/failure-modes.json': { why: 'patterns that match Portuguese input', strings: ['substitu[ií]da', 'c[oó]digo'] },
  'test/turnmesh.test.mjs': { why: 'fixture of Portuguese input', strings: ['Substituída.'] },
  'test/triage-words.test.mjs': { why: 'fixture of Portuguese input', strings: ['parada desde'] },
  'test/run.test.mjs': { why: 'file names that are not ASCII, on purpose', strings: ['é x.txt', 'new é.txt'] },
  'test/worktree.test.mjs': { why: 'a task id that is not ASCII, on purpose', strings: ["'ação'"] }
}

function textFiles(dir = '') {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : textFiles(path)
    return TEXT.test(path) && !SKIP_FILES.has(path) && !IGNORED_STATE.test(path) ? [path] : []
  })
}

const read = (path) => readFileSync(join(ROOT, path), 'utf8').normalize('NFC')

function looksPortuguese(line, allowed = []) {
  const rest = [...ALLOWED_ANYWHERE, ...allowed].reduce((text, ok) => text.replaceAll(ok, ''), line)
  return LETTERS.test(rest) || WORDS.test(rest)
}

test('tracked text is in English', () => {
  const found = textFiles().flatMap((path) => read(path).split('\n').flatMap((line, i) =>
    looksPortuguese(line, ALLOWED_IN[path]?.strings) ? [`${path}:${i + 1}: ${line.trim().slice(0, 120)}`] : []))
  assert.deepEqual(found, [], 'translate these lines, or add the string to the allowed list in this file with a reason')
})

test('every allowed string is still in its file', () => {
  for (const [path, { strings }] of Object.entries(ALLOWED_IN)) {
    const text = read(path)
    for (const string of strings) assert.ok(text.includes(string), `${path} no longer has ${string}: remove it from the list`)
  }
})

test('the scan tells Portuguese from English and honors allowed names', () => {
  assert.ok(looksPortuguese('Estude o escopo'))
  assert.ok(looksPortuguese('sem acentos: nao ha'))
  assert.ok(looksPortuguese('revisão'))
  assert.ok(!looksPortuguese('A paragraph about status `concluida` at github.com'))
  assert.ok(looksPortuguese('Thanks, José'))
  assert.ok(!looksPortuguese('Thanks, José', ['José']))
})
