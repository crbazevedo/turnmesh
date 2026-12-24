#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * TM-005: Prevents slice drift by asserting:
 * 1) package.json version matches folder basename (when semver-shaped)
 * 2) every test/*.test.mjs file is listed in scripts.test, unless it uses a
 *    wildcard or a bare `node --test`, which finds them all
 */
const findsAll = (script) => script.includes('*.test.mjs') || script.split(/&&|\|\||[;|]/).some((command) => {
  const [program, ...args] = command.trim().split(/\s+/)
  return basename(program) === 'node' && args.includes('--test') && args.every((arg) => arg.startsWith('-'))
})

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
    const listed = new Set(testScript.split(/[\s'"]+/).map((word) => basename(word)))
    const files = readdirSync(testDir).filter((f) => f.endsWith('.test.mjs')).sort()
    for (const f of files) {
      if (!listed.has(f)) {
        errors.push(`test file missing from scripts.test: test/${f}`)
      }
    }
  }

  return { ok: errors.length === 0, folder, version: pkg.version, errors }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] || process.cwd()
  const res = checkSliceConsistency(dir)
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ok ? 0 : 1)
}
