import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
    renameSync(tmp, filePath)
  } finally {
    rmSync(tmp, { force: true })
  }
}

/** Creates `path` only if it does not exist, even with concurrent writers. Returns whether it was created. */
export function createJsonExclusive(path, value) {
  ensureParent(path)
  const tmp = `${path}.${process.pid}.${Date.now()}.new`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  try {
    linkSync(tmp, path)
    return true
  } catch (err) {
    if (err.code === 'EEXIST') return false
    throw err
  } finally {
    rmSync(tmp, { force: true })
  }
}
