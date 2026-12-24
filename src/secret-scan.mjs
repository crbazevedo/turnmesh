#!/usr/bin/env node
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isMain } from './is-main.mjs'

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'jobs'])
const BINARY = /\.(png|jpg|jpeg|gif|pdf|sqlite|zip)$/i
const RULES = [
  { id: 'SEC-PATH', label: 'Absolute personal macOS/Linux home path', re: /\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+/g },
  { id: 'SEC-EMAIL', label: 'Email address', re: /[A-Za-z0-9._%+-]{1,64}@(?!local\b|example\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { id: 'SEC-TOKEN', label: 'Possible API key or secret token', re: /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xoxb-[A-Za-z0-9-]{16,})\b/g }
]

/** Credentials only: what must never leave this computer, even in a public diff. */
const CREDENTIALS = [
  RULES.find((r) => r.id === 'SEC-TOKEN'),
  { id: 'SEC-PRIVATE-KEY', label: 'Private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { id: 'SEC-SERVICE-KEY', label: 'Service key', re: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[ousr]_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,}|xox[aprs]-[A-Za-z0-9-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g },
  { id: 'SEC-LIVE-KEY', label: 'Payment or cloud key', re: /\b(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|ASIA[0-9A-Z]{16})\b|-----BEGIN PGP PRIVATE KEY BLOCK-----/g },
  { id: 'SEC-URL', label: 'Password inside an address', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]*:(?!\$|\{|<)[^\s/@'"]{3,}@/gi },
  { id: 'SEC-ASSIGNED', label: 'Secret written as a value', re: /(?:passw(?:or)?d|secret|token|api[_-]?key|access[_-]?key)\w*["']?\s*[:=]\s*["']?(?=[A-Za-z0-9+/_=-]*\d)[A-Za-z0-9+/_=-]{16,}/gi },
  // A password needs no digit. A reference to one, a placeholder or a form label is not one.
  { id: 'SEC-PASSWORD', label: 'Password written as a value', re: /passw(?:or)?d(?!\w*_FILE\b)\w*["']?\s*[:=]\s*(["'])(?!\$\{|\$\(|\$[A-Za-z_]\w*\1|\{\{|<|[•*xX.]+\1|(?:password|passwd|passwort|contraseña|senha|required|changeme|example|optional|hidden|invalid)\1)[^"'\s]{8,}\1/i },
  // Env-file style only: in code a lowercase name is usually given a variable, not the password itself.
  { id: 'SEC-PASSWORD', label: 'Password written as a value', re: /^[+ -]?\s*(?:-\s+)?["']?(?:export\s+)?(?!\w*_FILE\b)[A-Z0-9_]*PASSWORD[A-Z0-9_]*\s*[:=]\s*(?!\$|<|\{|process\.|None\b|null\b|(?:password|changeme|required|example)["']?\s*$)[^\s"'(),;]{8,}["']?\s*$/ }
]

/** Credential patterns in a text: which rule and on which line, never the value. */
export function scanCredentials(text) {
  return String(text).split('\n').flatMap((line, i) => CREDENTIALS.filter((r) => line.search(r.re) !== -1).map((r) => ({ rule: r.id, label: r.label, line: i + 1 })))
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (IGNORE_DIRS.has(name)) continue
    const full = join(dir, name)
    let isDir = false
    try { isDir = lstatSync(full).isDirectory() } catch { /* reported when it cannot be read */ }
    if (isDir) walk(full, out)
    else out.push(full)
  }
  return out
}

/**
 * Scans every text file, whatever its size. `ok` means all of them were read and
 * nothing was found: a file that cannot be read is listed in `unread` and is not ok.
 * Binary formats are not searched; `skippedBinary` lists them. A symbolic link is
 * checked by the path it stores, which is what git publishes, and is not followed.
 */
export function scanSecrets(rootDir) {
  const findings = []
  const unread = []
  const skippedBinary = []
  for (const file of walk(rootDir)) {
    const rel = relative(rootDir, file)
    let text
    try {
      const st = lstatSync(file)
      if (st.isSymbolicLink()) text = readlinkSync(file)
      else if (BINARY.test(file)) { skippedBinary.push(rel); continue }
      else if (st.isFile()) text = readFileSync(file, 'utf8')
      else throw new Error('not a regular file')
    } catch (err) {
      unread.push({ file: rel, reason: err.code || err.message })
      continue
    }
    const joined = text.includes('\0') ? text.replaceAll('\0', '') : '' // UTF-16 puts a NUL between letters
    for (const rule of RULES) {
      const matches = text.match(rule.re) ?? joined.match(rule.re)
      if (matches?.length) {
        findings.push({ file: rel, rule: rule.id, label: rule.label, count: matches.length })
      }
    }
  }
  return { ok: findings.length === 0 && unread.length === 0, rootDir, findings, unread, skippedBinary }
}

if (isMain(import.meta.url)) {
  const target = process.argv[2] || process.cwd()
  const res = scanSecrets(target)
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ok ? 0 : 1)
}
