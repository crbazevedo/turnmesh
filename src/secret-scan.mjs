#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'jobs'])
const RULES = [
  { id: 'SEC-PATH', label: 'Absolute personal macOS/Linux home path', re: /\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+/g },
  { id: 'SEC-EMAIL', label: 'Email address', re: /[A-Za-z0-9._%+-]+@(?!local\b|example\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { id: 'SEC-TOKEN', label: 'Possible API key or secret token', re: /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xoxb-[A-Za-z0-9-]{16,})\b/g }
]

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (IGNORE_DIRS.has(name)) continue
    const full = join(dir, name)
    let st
    try { st = statSync(full) } catch { continue }
    if (st.isDirectory()) walk(full, out)
    else if (st.size < 512000 && !/\.(png|jpg|jpeg|gif|pdf|sqlite|zip)$/i.test(name)) out.push(full)
  }
  return out
}

export function scanSecrets(rootDir) {
  const findings = []
  for (const file of walk(rootDir)) {
    const rel = relative(rootDir, file)
    if (rel === 'src/secret-scan.mjs') continue
    let text
    try { text = readFileSync(file, 'utf8') } catch { continue }
    for (const rule of RULES) {
      const matches = text.match(rule.re)
      if (matches?.length) {
        findings.push({ file: rel, rule: rule.id, label: rule.label, count: matches.length })
      }
    }
  }
  return { ok: findings.length === 0, rootDir, findings }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2] || process.cwd()
  const res = scanSecrets(target)
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ok ? 0 : 1)
}
