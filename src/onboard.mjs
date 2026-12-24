/**
 * First setup (TM-220, first slice): which AI tools are installed, what the user says they have, and what
 * does not work yet. It starts no tool, reads no key and writes nothing.
 */
import { join, resolve } from 'node:path'
import { URL_VAR } from './antigravity.mjs'
import { DISCOVERY_LOOPS } from './discovery.mjs'
import { findTools } from './init.mjs'
import { loopHealth } from './loop-health.mjs'
import { findProgram } from './run.mjs'

/** What a user can say they have, in the order it is listed. */
export const CHOICES = Object.freeze([
  Object.freeze({ id: 'claude', label: 'Claude Code' }),
  Object.freeze({ id: 'codex', label: 'Codex CLI' }),
  Object.freeze({ id: 'gemini', label: 'Gemini CLI' }),
  Object.freeze({ id: 'grok', label: 'Grok CLI' }),
  Object.freeze({ id: 'antigravity', label: 'Antigravity' }),
  Object.freeze({ id: 'openrouter', label: 'An OpenRouter API key (reviews from outside)' })
])

const SIGN_IN = { claude: '`claude auth status`' }

/**
 * Ids from an answer such as "1,4" or "claude grok"; "none" is an empty list. Throws when it cannot be read.
 * The error never repeats the answer, which could be a key pasted by mistake.
 */
export function parseAnswer(text) {
  const words = String(text).toLowerCase().split(/[\s,]+/).filter(Boolean)
  if (words.length === 1 && words[0] === 'none') return []
  const ids = words.map((word) => (/^\d+$/.test(word) ? CHOICES[Number(word) - 1]?.id : CHOICES.find((c) => c.id === word)?.id))
  if (!ids.length || ids.includes(undefined)) {
    throw new Error(`Answer with numbers from 1 to ${CHOICES.length} or names (${CHOICES.map((c) => c.id).join(', ')}), or "none". Do not type a key here.`)
  }
  return [...new Set(ids)]
}

/** The tools on the PATH, then in the folders the user named. Only those folders are looked into, not their subfolders. */
export function findInstalled({ find = findProgram, env = process.env, also = [] } = {}) {
  return findTools({ find, env }).map((tool) => {
    if (tool.path || tool.name === 'antigravity') return { ...tool, onPath: Boolean(tool.path) }
    const path = also.map((dir) => find(join(resolve(dir), tool.name))).find(Boolean) ?? null
    return { ...tool, path, onPath: false }
  })
}

const entry = (name, state, detail, next) => ({ name, state, detail, ...(next && { next }) })

function toolEntry(id, tool, also) {
  if (id === 'openrouter') {
    return entry(id, 'not wired', 'this setup does not store or look for keys yet',
      'follow "The OpenRouter key" and "Turn them on" in docs/external-reviews.md of TurnMesh, then run `external-review status`')
  }
  if (id === 'antigravity') {
    return tool
      ? entry(id, 'unchecked', `an address is set in ${URL_VAR}; it was not contacted`, 'start your bridge, then add "antigravity": {} to "tools" in tasks.json')
      : entry(id, 'not wired', `${URL_VAR} is not set`, 'run a bridge and set its address, as under "Antigravity" in the README of TurnMesh')
  }
  if (!tool?.path) {
    return entry(id, 'not found', also.length ? 'not on your PATH or in the folders you named' : 'not on your PATH',
      'install it, or if it is installed, run setup again with `--also <its folder>`')
  }
  // `run` looks for a program on the PATH, so one found elsewhere needs its full path.
  const bin = tool.onPath ? '' : ' Add its folder to your PATH, or give its full path as "bin" in tasks.json.'
  if (!tool.preset) {
    return entry(id, 'not wired', `found at ${tool.path}, but \`run\` does not know its command line`,
      `add "${id}" to "tools" in tasks.json, with "bin" and "args" containing {prompt}.${bin}`)
  }
  return entry(id, 'unchecked', `found at ${tool.path}; sign-in not checked`,
    `check with ${SIGN_IN[id] ?? `\`${id}\``}.${bin || ' Then run `init` inside your project.'}`)
}

/** What the event log shows about each outer loop. Null events means no log was given. */
function loopEntries(events, now) {
  if (events === null) {
    return [entry('outer loops', 'unchecked', 'no event log given. Your agent runs these loops; TurnMesh starts nothing on a timer',
      'once a session coordinates, run setup again with `--log <state-dir>/events.jsonl`; to begin, follow the Takeover Checklist in skills/turnmesh-handoff/SKILL.md')]
  }
  // Only these leave a record in the event log: the others cannot be judged from it.
  return loopHealth({ events, now })
    .filter((l) => l.state !== 'off' && (l.id === 'job_shop' || DISCOVERY_LOOPS.includes(l.id)))
    .map((l) => l.lastAt
      ? entry(l.id, 'ran', `last run recorded at ${l.lastAt}; whether it is still running was not checked`)
      : entry(l.id, 'never ran', 'no run in this event log', l.id === 'job_shop'
        ? 'add a task and start it: `coordinate <state-dir> add`, then `start`'
        : 'have the coordinator run one errand and record it with `discovery-record` (skills/turnmesh-proactive)'))
}

/** `have` are ids from `CHOICES`; `tools` come from `findInstalled`. */
export function onboard({ have, tools, also = [], events = null, now = Date.now() }) {
  return {
    have: have.map((id) => toolEntry(id, tools.find((t) => t.name === id), also)),
    unnamed: tools.filter((t) => t.path && !have.includes(t.name)).map((t) => t.name),
    loops: loopEntries(events, now)
  }
}

export function formatFound(tools) {
  return ['Found on this machine:', ...tools.map((t) => `  ${t.name}: ${t.path ?? 'not found'}`)].join('\n')
}

export function formatQuestion() {
  return ['Which of these do you have?', ...CHOICES.map((c, i) => `  ${i + 1}. ${c.label} (${c.id})`)].join('\n')
}

export function formatOnboard(report) {
  const rows = (items) => items.flatMap((i) => [`  ${i.state}: ${i.name}: ${i.detail}`, ...(i.next ? [`      next: ${i.next}`] : [])])
  return [
    'What you have',
    ...(report.have.length ? rows(report.have) : ['  nothing from the list. To see TurnMesh work with no AI tool, run `demo`.']),
    ...(report.unnamed.length ? [`  also found, not in your answer: ${report.unnamed.join(', ')}`] : []),
    'Outer loops',
    ...rows(report.loops),
    '',
    'For Node, git and your project, run `doctor`.'
  ].join('\n')
}
