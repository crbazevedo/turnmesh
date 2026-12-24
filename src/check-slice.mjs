#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, posix, resolve } from 'node:path'
import { isMain } from './is-main.mjs'

/**
 * TM-005: Prevents slice drift by asserting:
 * 1) package.json version matches folder basename (when semver-shaped)
 * 2) every test/*.test.mjs file is run by scripts.test: named there, matched by
 *    a wildcard, or found by a bare `node --test`
 */
const TAKES_VALUE = /\s(?:--test-(?:reporter|reporter-destination|name-pattern|skip-pattern|concurrency|timeout|shard|coverage-include|coverage-exclude)|--import|--require|-r|--loader)(?:\s+|=)(?:"[^"]*"|'[^']*'|\S+)/g
const RUNS_NO_TESTS = new Set(['eslint', 'prettier', 'biome', 'tsc', 'echo'])

/** The words of each command in the script that may run tests, without variables or option values. */
const testCommands = (script) => script.split(/&&|\|\||[;|]/)
  .map((command) => command.trim().replace(/^(?:npx\s+)?(?:cross-env\s+)?(?:\w+=\S*\s+)*/, '').replace(TAKES_VALUE, '').match(/"[^"]*"|'[^']*'|\S+/g) ?? [])
  .filter(([program]) => program && !RUNS_NO_TESTS.has(basename(program)))

const findsAll = ([program, ...args]) => basename(program) === 'node' && args.includes('--test') && args.every((arg) => arg.startsWith('-'))

/**
 * A path or wildcard from the script, as a pattern for paths inside the slice. The
 * shell reads an unquoted `**` as `*` when that finds something; node gets the rest.
 */
const pattern = (word, nested) => new RegExp(`^${posix.normalize(/^["']/.test(word) ? word.slice(1, -1) : nested ? word.replaceAll('**', '*') : word)
  .split(/(\*\*\/|\*)/).map((part) => part === '**/' ? '(?:.*/)?' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('')}$`)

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
  const commands = testCommands(testScript)
  if (existsSync(testDir) && !commands.some(findsAll)) {
    const nested = readdirSync(testDir, { recursive: true }).some((f) => /[\\/].*\.test\.mjs$/.test(f))
    const listed = commands.flat().map((word) => pattern(word, nested))
    const files = readdirSync(testDir).filter((f) => f.endsWith('.test.mjs')).sort()
    for (const f of files) {
      if (!listed.some((re) => re.test(`test/${f}`))) {
        errors.push(`test file missing from scripts.test: test/${f}`)
      }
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
