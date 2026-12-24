#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, posix, resolve } from 'node:path'
import { isMain } from './is-main.mjs'

/**
 * TM-005: Prevents slice drift by asserting:
 * 1) package.json version matches folder basename (when semver-shaped)
 * 2) every *.test.mjs file under test/ is run by scripts.test: named there, matched by
 *    a wildcard, or found by a bare `node --test`. Put `**` in quotes
 */
const TAKES_VALUE = /\s(?:--test-(?:reporter|reporter-destination|name-pattern|skip-pattern|concurrency|timeout|shard|coverage-include|coverage-exclude)|--import|--require|-r|--loader)(?:\s+|=)(?:"[^"]*"|'[^']*'|\S+)/g

/** What each `node --test` in the script is given to run. Nothing else counts, so an unknown runner is reported, not trusted. */
const testRuns = (script) => script.replace(TAKES_VALUE, '').split(/&&|\|\||[;|]/)
  .map((command) => command.match(/"[^"]*"|'[^']*'|\S+/g) ?? [])
  .map((words) => words.slice(words.findIndex((word) => basename(word) === 'node') + 1 || words.length))
  .filter((args) => args.includes('--test'))
  .map((args) => args.filter((arg) => !arg.startsWith('-')))

const pattern = (path) => new RegExp(`^${posix.normalize(path)
  .split(/(\*\*\/|\*)/).map((part) => part === '**/' ? '(?:.*/)?' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('')}$`)

/** The shell reads an unquoted `**` as `*`; node reads a quoted one as any number of folders. */
const unquote = (word) => /^["']/.test(word) ? word.slice(1, -1) : word.replaceAll('**', '*')

export function checkSliceConsistency(sliceDir) {
  const folder = basename(resolve(sliceDir))
  const pkgPath = join(sliceDir, 'package.json')
  const testDir = join(sliceDir, 'test')
  const errors = []

  if (!existsSync(pkgPath)) {
    return { ok: false, folder, errors: ['package.json missing'] }
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  if (/^\d+\.\d+\.\d+$/.test(folder) && pkg.version !== folder) {
    errors.push(`version mismatch: folder=${folder} package.json=${pkg.version}`)
  }

  const testScript = String(pkg.scripts?.test || '')
  const runs = testRuns(testScript)
  // Without a file to run, node finds every test itself.
  if (existsSync(testDir) && !runs.some((given) => given.length === 0)) {
    const files = readdirSync(testDir, { recursive: true }).map((f) => `test/${f.replaceAll('\\', '/')}`).sort()
    const given = runs.flat().map((word) => pattern(unquote(word)))
    for (const f of files) {
      if (f.endsWith('.test.mjs') && !given.some((re) => re.test(f))) errors.push(`test file not run by "node --test" in scripts.test: ${f}`)
    }
  }

  return { ok: errors.length === 0, folder, version: pkg.version, errors }
}

if (isMain(import.meta.url)) {
  const dir = process.argv[2] || process.cwd()
  const res = checkSliceConsistency(dir)
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ok ? 0 : 1)
}
