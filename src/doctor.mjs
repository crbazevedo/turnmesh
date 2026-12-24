import { join, posix, win32 } from 'node:path'
import { projectState } from './events.mjs'
import { findTools } from './init.mjs'
import { TOOL_PRESETS } from './run.mjs'

/**
 * What works on this machine, what is unknown, and one next step. Everything it knows comes
 * from `probes`, so it starts no AI tool, reads no credentials and uses no quota.
 *
 * probes: `find(program)` path or null; `version(path)` first line of `--version` or null;
 * `read(file)` text, null when absent, throws otherwise; `exists(path)`; `project(dir)` as
 * `inspectProject`; plus `nodeVersion`, `platform`, `env`, `cwd`, `root` (of TurnMesh) and
 * `self`, how to start this command line.
 *
 * Every item is `{ name, state, detail }`, and has `do` unless its state is "ok".
 */

// Where a person can see each tool's quota, as the README lists it. Doctor takes no reading.
const QUOTA = { claude: '`/usage` inside claude', grok: '`grok usage --json`' }
// How a person can check a sign-in. Doctor runs none of these.
const SIGN_IN = {
  claude: 'run `claude auth status`',
  codex: 'run `codex login status`',
  grok: 'run `grok usage --json`'
}
const item = (name, state, detail, todo) => ({ name, state, detail, ...(todo && { do: todo }) })

/** One argument of a command to copy. cmd.exe does not read single quotes, and Git Bash drops bare backslashes. */
export function quote(text, platform = process.platform) {
  if (platform === 'win32') return /^[\w./:~-]+$/.test(text) ? text : `"${text}"`
  return /^(?!~)[\w./~-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`
}

function parseJson(read, file) {
  try { return JSON.parse(read(file)) } catch { return null }
}

function nodeItem({ nodeVersion, read, root }) {
  const wanted = parseJson(read, join(root, 'package.json'))?.engines?.node ?? null
  const min = /^>=\s*(\d+)$/.exec(wanted ?? '')?.[1]
  if (!min) return item('node', 'unknown', `${nodeVersion}; the version TurnMesh needs could not be read`, 'check "engines" in the package.json of TurnMesh')
  return Number(/\d+/.exec(nodeVersion)?.[0]) >= Number(min)
    ? item('node', 'ok', `${nodeVersion} (needs ${wanted})`)
    : item('node', 'problem', `${nodeVersion} is too old (needs ${wanted})`, `install Node.js ${min} or newer`)
}

function gitItem({ find, version }) {
  const path = find('git')
  if (!path) return item('git', 'problem', 'not found', 'install git and put it on your PATH')
  const line = version(path)
  return line ? item('git', 'ok', line) : item('git', 'problem', 'found, but `git --version` failed', 'run `git --version` and fix what it reports')
}

function projectItem({ project, cwd }, git) {
  if (git.state !== 'ok') return item('project', 'unknown', 'not checked without git', 'fix git first')
  const found = project(cwd)
  if (found.ok) return item('project', 'ok', `git repository with a commit${found.dirty ? '; uncommitted changes are not included in a run' : ''}`)
  const noCommit = found.gitError === undefined // only the commit check failed: git itself read the folder
  // `git init` helps only where there is no repository: any other refusal is git's to explain.
  if (!noCommit && !/not a git repository \(or any/.test(found.gitError)) {
    const owner = /dubious ownership/.test(found.gitError) ? '; if you trust this folder, allow it with git\'s `safe.directory` setting' : ''
    return item('project', 'attention', `git could not read this folder: ${found.gitError?.split('\n')[0] || found.error}`, `run \`git status\` and fix what it reports${owner}`)
  }
  return item('project', 'attention', noCommit ? 'git repository without a commit; `run` needs one' : 'not a git repository; `run` needs one with a commit',
    `${noCommit ? '' : 'run `git init`, then '}\`git add <your files>\` and \`git commit -m "first commit"\``)
}

function harnessItems({ find, exists, platform, env }) {
  const clis = findTools({ find }).map(({ name, path, preset }) => {
    const telemetry = { measured: false, source: QUOTA[name] ?? null }
    const command = preset ? 'built in' : 'needs "bin" and "args"'
    const todo = !path ? `only if you use it: install it and put \`${name}\` on your PATH`
      : preset ? null : `add "${name}" to "tools" in a task file, with "bin" and "args" containing {prompt}`
    const detail = path ? `found at ${path}` : 'not found'
    return { ...item(name, !path ? 'missing' : preset ? 'ok' : 'attention', detail, todo), found: Boolean(path), path, command, telemetry }
  })
  const places = ['/Applications', ...(env.HOME ? [join(env.HOME, 'Applications')] : [])]
  const app = platform === 'darwin' ? places.map((dir) => join(dir, 'Antigravity.app')).find(exists) ?? null : null
  const found = platform === 'darwin' ? Boolean(app) : null
  return [...clis, {
    ...item('antigravity', found ? 'attention' : found === null ? 'unknown' : 'missing',
      found ? `app found at ${app}` : found === null ? 'app not looked for on this system' : 'app not found',
      found ? 'use it by hand: `run` reaches this app only through a bridge you supply (README, "Antigravity")' : 'only if you use it: install the Antigravity app; `run` needs a bridge you supply (README, "Antigravity")'),
    found, path: app, command: 'app, not a command line', telemetry: { measured: false, source: null }
  }]
}

// Doctor starts no AI tool, so an installed tool's account is unknown, not guessed.
function accountItems(harnesses) {
  return harnesses.filter((h) => h.found).map((h) => item(h.name, 'unknown', 'sign-in not checked, as doctor starts no AI tool',
    `to check, ${SIGN_IN[h.name] ?? `open ${h.name === 'antigravity' ? 'the app' : `\`${h.name}\``} and see that you are signed in`}`))
}

function logItem({ read, self, platform }, file, named) {
  const shown = quote(file, platform)
  let text
  try { text = read(file) } catch (err) {
    return item('events', 'problem', `${file} could not be read (${err.code ?? 'error'})`, `check that ${shown} is a file you can read`)
  }
  if (text === null) {
    return named
      ? item('events', 'problem', `no event log at ${file}`, 'check the path: `doctor <events.jsonl>`')
      : item('events', 'ok', 'no events.jsonl here, which is normal')
  }
  const lines = text.split('\n').filter(Boolean)
  const events = []
  let damaged = 0
  let torn = false
  for (const [i, line] of lines.entries()) {
    let event = null
    try { event = JSON.parse(line) } catch { /* counted below */ }
    if (event !== null && typeof event === 'object') events.push(event)
    else if (i === lines.length - 1 && !text.endsWith('\n')) torn = true
    else damaged += 1
  }
  let replays = true
  try { projectState(events) } catch { replays = false }
  const last = Date.parse(events.filter((e) => typeof e.at === 'string').at(-1)?.at)
  const facts = {
    file, events: events.length, last: Number.isNaN(last) ? null : new Date(last).toISOString(), replays, damaged, torn
  }
  const detail = [
    `${file}: ${facts.events} events`,
    facts.last ? `last at ${facts.last}` : 'no time recorded',
    replays ? 'replays' : 'does not replay',
    damaged && `${damaged} damaged lines, skipped`,
    torn && 'last line is torn (a write was cut off)'
  ].filter(Boolean).join(', ')
  const todo = !replays ? `keep a copy, then find the bad event with \`${self} replay ${shown} --at <number>\``
    : damaged ? `keep a copy, then compare it with what is read: \`${self} events ${shown}\``
      : torn ? `check that the last event you expect is there: \`${self} events ${shown}\`` : null
  return { ...item('events', !replays ? 'problem' : todo ? 'attention' : 'ok', detail, todo), ...facts }
}

function optionalItems({ find, version }) {
  const path = find('gh')
  const line = path && version(path)
  return [line
    ? item('gh', 'ok', `${line} (only for pull requests)`)
    : item('gh', path ? 'attention' : 'missing', path ? 'found, but `gh --version` failed' : 'not found (only for pull requests)',
      path ? 'only for pull requests: run `gh --version` and fix what it reports' : 'only if you want pull requests: install GitHub CLI')]
}

/** The first tool of the task file that `run` could not start, as a next step, or null. */
function toolStep(find, tools) {
  for (const [name, given] of Object.entries(tools)) {
    if (!given || typeof given !== 'object' || given.enabled === false) continue
    const bin = given.bin ?? (Object.hasOwn(TOOL_PRESETS, name) ? TOOL_PRESETS[name].bin : null)
    const named = typeof bin === 'string' && bin !== ''
    const args = given.args ?? (Object.hasOwn(TOOL_PRESETS, name) ? TOOL_PRESETS[name].args : null)
    const usable = Array.isArray(args) && args.some((a) => typeof a === 'string' && a.includes('{prompt}'))
    if (named && usable && find(bin)) continue
    const command = named && usable
      ? `install \`${bin}\` and put it on your PATH, or change the "bin" of "${name}" in tasks.json`
      : `give "${name}" in tasks.json a "bin" and "args" containing {prompt}`
    return { step: 'tool', command, why: `tasks.json uses ${name}, which \`run\` cannot start yet` }
  }
  return null
}

function nextStep({ find, read, exists, platform, cwd, root, self }, core, harnesses) {
  const broken = core.find((c) => c.name !== 'project' && c.state === 'problem')
  if (broken) return { step: 'fix', command: broken.do, why: `TurnMesh cannot work until ${broken.name} is fixed` }
  const demo = (why) => ({ step: 'demo', command: `${self} demo`, why })
  const project = core.find((c) => c.name === 'project')
  const top = project.top ?? cwd
  // git writes `C:/...` on Windows, where Node writes `C:\...`.
  const same = (path) => platform === 'win32' ? win32.resolve(path).toLowerCase() : posix.resolve(path)
  if (same(top) === same(root)) return demo('this is the TurnMesh folder: see it work, then run doctor inside your own project')

  const file = join(cwd, 'tasks.json')
  const hasTasks = exists(file)
  if (project.state !== 'ok') return { step: 'project', command: project.do, why: 'every task starts from your last commit' }
  if (!hasTasks) {
    const builtIn = harnesses.some((h) => h.found && h.command === 'built in')
    return { step: 'init', command: `${self} init`, why: builtIn ? 'writes a starter tasks.json for the tools found' : `writes a tasks.json and says what to fill in; to see TurnMesh work first, with no AI tool: ${self} demo` }
  }

  const run = { step: 'run', command: `${self} run tasks.json`, why: 'shows the plan and starts nothing; add --yes to start' }
  const tools = parseJson(read, file)?.tools
  if (!tools || typeof tools !== 'object') return run
  const stuck = toolStep(find, tools)
  if (stuck) return stuck
  // `run` keeps its work beside the project, so that folder means a run has happened.
  if (Object.keys(tools).length !== 1 || !exists(`${top}-turnmesh`)) return run
  const other = harnesses.find((h) => h.found && h.name !== 'antigravity' && !Object.hasOwn(tools, h.name))
  const needs = other?.command === 'built in' ? '' : ', with "bin" and "args" containing {prompt}'
  return {
    step: 'second-harness',
    command: other ? `add "${other.name}" to "tools" in tasks.json${needs}` :'install another AI command line, then add it to "tools" in tasks.json with "bin" and "args"',
    why: 'you have run tasks with one tool; a second one can share the work'
  }
}

export function diagnose(probes, { log = null } = {}) {
  const git = gitItem(probes)
  let top
  const project = projectItem({ ...probes, project: (dir) => { const found = probes.project(dir); top = found.top; return found } }, git)
  const core = [nodeItem(probes), git, { ...project, ...(top && { top }) }]
  const harnesses = harnessItems(probes)
  const events = logItem(probes, log ?? 'events.jsonl', log !== null)
  const optional = optionalItems(probes)
  return {
    // Only Node and git stop TurnMesh from working.
    ok: core.every((c) => c.name === 'project' || c.state !== 'problem'),
    core,
    harnesses,
    accounts: accountItems(harnesses),
    events,
    optional,
    next: nextStep(probes, core, harnesses)
  }
}

export function formatDoctor(report, { home = null } = {}) {
  // Only where a path starts: /root is also a folder inside /srv/root.
  const start = home && home !== '/' && new RegExp(`(?<!\\S)${home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[/\\\\])`, 'g')
  const tidy = (text) => start ? text.replace(start, '~') : text
  const quota = ({ source }) => `unmeasured (${source ? `you can see it with ${source}` : 'no known source'})`
  const rows = (title, items, extra = () => []) => [
    title,
    ...(items.length ? items.flatMap((i) => [
      `  ${i.state.padEnd(9)} ${i.name}: ${tidy(i.detail)}`,
      ...extra(i).map((line) => `            ${line}`),
      // Not shortened: a command must work as written.
      ...(i.do ? [`            do: ${i.do}`] : [])
    ]) : ['  no AI tool found, so there is no account to report'])
  ]
  return [
    ...rows('Core', report.core),
    ...rows('AI tools', report.harnesses, (h) => [`command: ${h.command}; quota: ${quota(h.telemetry)}`]),
    ...rows('Accounts', report.accounts),
    ...rows('Event log', [report.events]),
    ...rows('Optional', report.optional),
    '',
    `Next: ${report.next.command}`,
    `      (${report.next.why})`
  ].join('\n')
}
