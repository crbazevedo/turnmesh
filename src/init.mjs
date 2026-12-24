import { createJsonExclusive } from './atomic.mjs'
import { findProgram, TOOL_PRESETS } from './run.mjs'

const LOOKED_FOR = ['claude', 'grok', 'codex', 'gemini']

/** Where each AI tool is installed, or null, and whether its command line is known. Starts none of them. */
export function findTools({ find = findProgram } = {}) {
  return LOOKED_FOR.map((name) => {
    const preset = Object.hasOwn(TOOL_PRESETS, name)
    return { name, path: find(preset ? TOOL_PRESETS[name].bin : name), preset }
  })
}

/** Writes a task file for `turnmesh run` that uses these tools. Never replaces a file: returns whether it was created. */
export function writeStarter(file, names) {
  const starter = {
    tools: Object.fromEntries(names.map((name) => [name, {}])),
    tasks: [{ id: 'docs', prompt: 'Document the public functions' }]
  }
  try { return createJsonExclusive(file, starter) } catch (err) {
    throw new Error(`Could not write ${file}: ${err.message}`)
  }
}
