import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function ensureParent(filePath) {
  mkdirSync(dirname(filePath), { recursive: true })
}

export function readJsonSafe(filePath, fallback = null) {
  if (!existsSync(filePath)) return fallback
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

export function writeJsonAtomic(filePath, data) {
  ensureParent(filePath)
  const tmp = `${filePath}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 8)}`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  renameSync(tmp, filePath)
}
