#!/usr/bin/env node
/**
 * CI-enforceable README Standard validator (`TM-100`).
 * Enforces `docs/readme-standard.md`:
 *  1. <= 120 lines hard cap.
 *  2. Zero internal ticket IDs (`TM-xxx`, `OV-xxx`, `RCT-xxx`, `META-xxx`).
 *  3. Zero perishable hand-typed test counts (e.g. `91 tests`, `91/91`).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export function checkReadme(markdown, { maxLines = 120 } = {}) {
  const errors = []
  const text = String(markdown || '')
  const lines = text.split(/\r?\n/)
  if (lines.length > maxLines) {
    errors.push(`README exceeds ${maxLines}-line cap (${lines.length} lines)`)
  }
  const ticketMatch = text.match(/\b(?:TM|OV|RCT|META)-\d{2,4}\b/)
  if (ticketMatch) {
    errors.push(`README contains internal ticket ID: "${ticketMatch[0]}"`)
  }
  const countMatch = text.match(/\b(?:\d+\/)?\d+\s+(?:tests|passing|passed)\b|(?<![\w/.-])(\d+)\/\1(?![\w/]|[.-]\w)/i)
  if (countMatch) {
    errors.push(`README contains perishable hand-typed test count: "${countMatch[0]}"`)
  }
  return { ok: errors.length === 0, lineCount: lines.length, errors }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] || 'README.md'
  const res = checkReadme(readFileSync(target, 'utf8'))
  console.log(JSON.stringify(res, null, 2))
  if (!res.ok) process.exitCode = 1
}
