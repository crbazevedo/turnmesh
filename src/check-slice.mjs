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
const findsAll = (script) => script.split(/&&|\|\||[;|]/).some((command) => {
  const [program, ...args] = command.trim().replace(/^(?:(?:npx\s+)?cross-env\s+)?(?:\w+=\S*\s+)*/, '').split(/\s+/)
  return basename(program) === 'node' && args.includes('--test') && args.every((arg) => arg.startsWith('-'))
})

/** A path or wildcard from the script, as a pattern for paths inside the slice. */
const pattern = (word) => new RegExp(`^${posix.normalize(word)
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
  if (existsSync(testDir) && !findsAll(testScript)) {
    const listed = testScript.split(/[\s'"]+/).filter(Boolean).map(pattern)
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
