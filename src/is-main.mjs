import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Whether this module is the program being run. Links are resolved on both sides:
 * Node resolves them in `import.meta.url` but not in `process.argv[1]`, so a check
 * started through a linked folder would otherwise do nothing and exit as if it passed.
 */
export function isMain(moduleUrl) {
  if (!process.argv[1]) return false
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl)) } catch { return false }
}
