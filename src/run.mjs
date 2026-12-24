import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { envFor, startCliAdapter } from './adapters.mjs'
import { antigravityTool } from './antigravity.mjs'
import { admitTask, contractGaps, outOfScope } from './contract.mjs'
import { appendEvent } from './events.mjs'
import { selectHarness } from './router.mjs'
import { runLoop } from './runner.mjs'
import { getTaskTypeMeta, isValidTaskType } from './task-types.mjs'
import { landWork, saveWork } from './worktree.mjs'

/** Tools whose command line is known. Any other needs its own `bin` and `args`. */
export const TOOL_PRESETS = Object.freeze({
  claude: Object.freeze({ bin: 'claude', args: Object.freeze(['-p', '--permission-mode', 'acceptEdits', '--', '{prompt}']) })
})
const TASK_FIELDS = ['id', 'title', 'prompt', 'kind', 'effort', 'check', 'files', 'dependsOn']
const STORY_FIELDS = ['story', 'check', 'notes']
const MAX_MINUTES = 24 * 60
/** The files a task may change, in the form `contract.mjs` reads. Only `writeScope` is the user's. */
const scopeOf = (files) => ({ taskId: 'run', doneCriteria: [{ id: 'files', text: 'changes only its files' }], writeScope: files, size: { files: 0, lines: 0 } })
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Full path of an installed program, or null. Does not start it. */
export function findProgram(bin) {
  const found = bin.includes('/') ? [resolve(bin)] : (process.env.PATH || '').split(delimiter).filter(Boolean).map((dir) => resolve(dir, bin))
  return found.find((file) => {
    try { accessSync(file, constants.X_OK); return statSync(file).isFile() } catch { return false }
  }) ?? null
}

const storyDeps = (story) => [story.dependsOn ?? []].flat()

/** Why a story cannot start now, or an empty list. It may wait on the stories `inFile`, which run first. */
function storyProblems(story, stories, inFile) {
  if (story.status === 'concluida') return ['is already done']
  if (story.status !== 'pronta') return [`is ${story.status ?? 'without a status'}, not ready to start`]
  if (!story.contract) return ['has no contract, so nothing says what done means or which files it may change']
  const { action, reasons } = admitTask({ ...story.contract, taskId: story.id })
  const waiting = storyDeps(story).filter((id) => !inFile.has(id) && stories.find((s) => s?.id === id)?.status !== 'concluida')
  return [
    ...(action === 'admit' ? [] : [`${action === 'split' ? 'is too large' : 'has an incomplete contract'}: ${reasons.join('; ')}`]),
    ...(waiting.length ? [`waits on ${waiting.join(', ')}, not done yet`] : [])
  ]
}

/** The task a story describes. `given` is its entry in the task file. */
function storyTask(story, given, inFile) {
  const { id, title, kind, effort, evidence, contract } = story
  const dependsOn = storyDeps(story).filter((dep) => inFile.has(dep))
  const { doneCriteria, writeScope, size } = contract
  const prompt = [
    title ?? id,
    `Done means:\n${doneCriteria.map((c) => `- ${c.text}`).join('\n')}`,
    writeScope.length
      ? `You may change only: ${writeScope.join(', ')}. Keep the whole change, tests included, within ${size.files} files and ${size.lines} lines, added plus removed.`
      : 'Do not change any file.',
    evidence && `Evidence: ${evidence}`,
    given.notes
  ].filter(Boolean).join('\n\n')
  // Tools are chosen by what they can do, and for them a bug or a feature is code.
  const toolKind = isValidTaskType(kind) && getTaskTypeMeta(kind).requiresCode ? 'code' : kind
  return { id, title, prompt, kind: toolKind, effort, files: writeScope, dependsOn, ...('check' in given && { check: given.check }) }
}

/** The tasks, each after those it depends on, or the ids that wait on each other in a `circle`. */
function inOrder(tasks) {
  const ordered = []
  const placed = new Set()
  const waitsOn = (task) => (task.dependsOn ?? []).find((id) => !placed.has(id))
  for (let rest = tasks; rest.length; rest = rest.filter((t) => !placed.has(t.id))) {
    const next = rest.filter((t) => !waitsOn(t))
    if (!next.length) {
      const path = [rest[0].id]
      for (;;) {
        const id = waitsOn(rest.find((t) => t.id === path.at(-1)))
        if (path.includes(id)) return { circle: [...path.slice(path.indexOf(id)), id] }
        path.push(id)
      }
    }
    for (const t of next) { ordered.push(t); placed.add(t.id) }
  }
  return { ordered }
}

/**
 * Reads a task file: `{ tools: { claude: {} }, tasks: [{ id, prompt, check, files, dependsOn }], minutes }`.
 * `check` is a program and its arguments; `files` are the paths the task may change;
 * `dependsOn` are the ids of tasks whose finished work it starts from. All three are optional.
 * A task may instead be `{ story, check, notes }`. `roadmap` then gives the `stories`, or the `error` that kept them from being read.
 * Returns what would run, each task after those it depends on, or every reason it cannot. Starts nothing.
 */
export function planRun(input, { find = findProgram, antigravity = {}, roadmap = () => ({ error: 'there is no roadmap to read stories from' }) } = {}) {
  const errors = []
  if (!isObject(input)) return { ok: false, errors: ['the task file must hold one JSON object'] }
  const minutes = input.minutes ?? 30
  if (!(typeof minutes === 'number' && minutes > 0 && minutes <= MAX_MINUTES)) errors.push(`minutes must be a number from 0 to ${MAX_MINUTES}`)
  if (!isObject(input.tools) || !Object.keys(input.tools).length) errors.push('tools must name at least one AI tool, for example {"claude": {}}')

  const tools = []
  for (const [name, given] of Object.entries(isObject(input.tools) ? input.tools : {})) {
    if (!isObject(given)) { errors.push(`${name}: must be an object, for example {}`); continue }
    if (given.enabled === false) continue
    // With its own `bin` or `args`, it is a command-line tool like any other.
    if (name === 'antigravity' && !('bin' in given || 'args' in given)) {
      const { capacity = 1 } = given
      if (!Number.isInteger(capacity) || capacity < 1) errors.push(`${name}: capacity must be a whole number from 1`)
      const { start, error } = antigravityTool(antigravity)
      if (error) errors.push(`${name}: ${error}`)
      else tools.push({ name, start, capacity })
      continue
    }
    const { bin, args, capacity = 2 } = { ...(Object.hasOwn(TOOL_PRESETS, name) && TOOL_PRESETS[name]), ...given }
    if (typeof bin !== 'string' || !bin || !Array.isArray(args) || !args.every((a) => typeof a === 'string') || !args.some((a) => a.includes('{prompt}'))) {
      errors.push(`${name}: needs "bin" and "args", with {prompt} where the task text goes`)
      continue
    }
    if (!Number.isInteger(capacity) || capacity < 1) errors.push(`${name}: capacity must be a whole number from 1`)
    const path = find(bin)
    if (path) tools.push({ name, bin: path, args: [...args], capacity })
    else errors.push(`${name}: the program "${bin}" was not found`)
  }
  if (!errors.length && !tools.length) errors.push('every tool is disabled')

  const tasks = []
  const seen = new Set()
  if (!Array.isArray(input.tasks) || !input.tasks.length) errors.push('tasks must list at least one task')
  const entries = Array.isArray(input.tasks) ? input.tasks : []
  const isStory = (given) => isObject(given) && 'story' in given
  const { stories, error } = entries.some(isStory) ? roadmap() : {}
  if (error) errors.push(error)
  const storyIds = new Set(entries.filter(isStory).map((given) => given.story))
  const ids = new Set([...storyIds, ...entries.filter((given) => isObject(given) && !isStory(given)).map((given) => given.id)])
  for (const [i, given] of entries.entries()) {
    let task = isObject(given) ? given : {}
    if (isStory(given)) {
      const name = typeof given.story === 'string' && given.story ? given.story : `task ${i + 1}`
      const extra = Object.keys(given).filter((key) => !STORY_FIELDS.includes(key))
      if (extra.length) errors.push(`${name}: a story entry may only add check and notes, not ${extra.join(', ')}`)
      if ('notes' in given && typeof given.notes !== 'string') errors.push(`${name}: notes must be text`)
      if (error) continue
      const story = stories.find((s) => s?.id === given.story)
      const problems = story ? storyProblems(story, stories, storyIds) : ['is not in roadmap.json as of the last commit']
      errors.push(...problems.map((problem) => `${name}: ${problem}`))
      if (problems.length) continue
      task = storyTask(story, given, storyIds)
    }
    const at = typeof task.id === 'string' && task.id ? task.id : `task ${i + 1}`
    // The id names a folder, a branch and a log file, on disks that may ignore case.
    if (typeof task.id !== 'string' || !/^[a-z\d][\w-]{0,60}$/i.test(task.id)) errors.push(`${at}: id must be letters, digits, "-" or "_", up to 61`)
    else if (seen.has(task.id.toLowerCase())) errors.push(`${at}: this id is used twice`)
    else seen.add(task.id.toLowerCase())
    if (typeof task.prompt !== 'string' || !task.prompt.trim()) errors.push(`${at}: prompt is missing`)
    const deps = task.dependsOn ?? []
    if (!Array.isArray(deps) || !deps.every((id) => typeof id === 'string')) errors.push(`${at}: dependsOn must list ids of other tasks in this file, for example ["docs"]`)
    else {
      if (deps.includes(task.id)) errors.push(`${at}: depends on itself`)
      const missing = deps.filter((id) => !ids.has(id))
      if (missing.length) errors.push(`${at}: depends on ${missing.join(', ')}, not in this file`)
    }
    const unknown = Object.keys(task).filter((key) => !TASK_FIELDS.includes(key))
    if (unknown.length) errors.push(`${at}: unknown field ${unknown.join(', ')}`)
    const { check, files } = task
    if ('check' in task) {
      if (!Array.isArray(check) || !check[0] || !check.every((a) => typeof a === 'string')) errors.push(`${at}: check must list a program and its arguments, for example ["npm", "test"]`)
      // A path may name something in the task's own folder, which does not exist yet.
      else if (!check[0].includes('/') && !find(check[0])) errors.push(`${at}: the check program "${check[0]}" was not found`)
    }
    if ('files' in task) {
      if (!Array.isArray(files)) errors.push(`${at}: files must list the paths the task may change, for example ["src/", "README.md"]`)
      else errors.push(...contractGaps(scopeOf(files)).map((gap) => `${at}: ${gap.replace('writeScope', 'files')}`))
    }
    const effort = task.effort ?? 'M'
    if (!['S', 'M', 'L'].includes(effort)) errors.push(`${at}: effort must be S, M or L`)
    const ready = { id: task.id, title: task.title ?? task.id, prompt: task.prompt, kind: task.kind ?? 'code', effort, ...(check && { check }), ...(files && { files }), ...(deps.length && { dependsOn: [...new Set(deps)] }) }
    const open = Object.fromEntries(tools.map((t) => [t.name, OPEN]))
    if (!errors.length && !selectHarness(ready, tools.map((t) => t.name), { budgets: open, stats: {}, used: {}, capacities: {} })) {
      errors.push(`${at}: none of the tools takes "${ready.kind}" tasks`)
    }
    tasks.push(ready)
  }
  const { ordered, circle } = errors.length ? {} : inOrder(tasks)
  if (circle) errors.push(`these tasks wait on each other in a circle: ${circle.join(' -> ')}`)
  return errors.length ? { ok: false, errors } : { ok: true, errors: [], minutes, tools, tasks: ordered }
}

// Usage is not measured here, so nothing is claimed about it: a tool is open until it says otherwise.
const OPEN = Object.freeze({ available: true, chunkPolicy: 'L', measured: false })

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env: envFor(cwd), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return { ok: r.status === 0, out: (r.stdout || '').trim(), raw: r.stdout || '' }
}

/** Commits made in this folder and left on another branch. Merely looking at another branch does not count, and neither does a commit that was amended away. */
function parkedCommits(cwd, base) {
  const log = git(cwd, 'log', '-g', '--no-show-signature', '--format=%H %gs', 'HEAD', '--')
  // The folder's own start is always there, unless git keeps no such log.
  if (!log.ok || !log.out) return null
  const made = log.out.split('\n').filter((row) => row && !/^\S+ (checkout|reset):/.test(row)).map((row) => row.split(' ')[0])
  if (!made.length) return []
  const away = git(cwd, 'rev-list', '--no-walk', ...new Set(made), '--not', base, 'HEAD', '--')
  if (!away.ok) return null
  return away.out.split('\n').filter((sha) => sha && git(cwd, 'for-each-ref', '--contains', sha, 'refs/heads').out)
}

/** Files that differ from `base` in a task's folder: committed (on any branch), staged, edited, new, renamed (both names) or deleted. Null when git cannot say. */
function changedFiles(cwd, base) {
  const parked = parkedCommits(cwd, base)
  if (!parked) return null
  const diff = ['diff', '--name-only', '--no-renames', '-z']
  // Three looks, because an edit undone in one place may still be in another.
  const seen = [
    [...diff, base, 'HEAD'], [...diff, '--cached', base], [...diff, base], ['ls-files', '--others', '--exclude-standard', '-z'],
    ...parked.map((sha) => ['diff-tree', '-r', '-m', '--root', '--no-commit-id', '--name-only', '--no-renames', '-z', sha])
  ].map((args) => git(cwd, ...args, '--'))
  return seen.every((r) => r.ok) ? [...new Set(seen.flatMap((r) => r.raw.split('\0').filter(Boolean)))].sort() : null
}

/** The project a run would work on, or why it cannot. */
export function inspectProject(dir) {
  const top = git(dir, 'rev-parse', '--show-toplevel')
  if (!top.ok || !top.out) {
    // Asked again in English, so a caller can tell why git refused.
    const why = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, env: { ...envFor(dir), LC_ALL: 'C' }, encoding: 'utf8' })
    return { ok: false, error: `${resolve(dir)} is not inside a git project`, gitError: (why.stderr || '').trim() }
  }
  const head = git(top.out, 'rev-parse', '--verify', 'HEAD')
  if (!head.ok) return { ok: false, error: 'the project has no commit yet, and every task starts from the last commit' }
  return { ok: true, top: top.out, head: head.out, dirty: git(top.out, 'status', '--porcelain').out !== '' }
}

/** The stories of the project's roadmap in the commit every task starts from, or why they cannot be read. */
export function readStories(project) {
  if (!project.ok) return { error: project.error }
  const file = git(project.top, 'show', `${project.head}:roadmap.json`)
  if (!file.ok) return { error: 'the last commit has no roadmap.json at the top of the project' }
  try {
    const stories = JSON.parse(file.raw)?.stories
    return Array.isArray(stories) ? { stories } : { error: 'roadmap.json in the last commit has no list of stories' }
  } catch (err) {
    return { error: `roadmap.json in the last commit is not valid JSON: ${err.message.replace(/\s+/g, ' ')}` }
  }
}

function newRunDir(top, now) {
  const base = join(dirname(top), `${basename(top)}-turnmesh`)
  mkdirSync(base, { recursive: true })
  const stamp = new Date(now).toISOString().slice(0, 19).replace(/[:T]/g, '-')
  for (let n = 1; ; n++) {
    const dir = join(base, n === 1 ? stamp : `${stamp}-${n}`)
    if (!existsSync(dir)) { mkdirSync(dir); return dir }
  }
}

/**
 * Runs a plan from `planRun`, several tasks at once, each in its own git worktree
 * beside the project. Returns `{ dir, results }`; a result says whether the task is
 * done and where its work is, or why it failed. `signal` stops everything.
 * `verdict` says how a task with `check` or `files` did, and is null for one that was not checked.
 */
export async function runTasks(plan, project, { onStart = () => {}, onEnd = () => {}, onCheck = () => {}, signal = null } = {}) {
  const dir = newRunDir(project.top, Date.now())
  const logPath = join(dir, 'events.jsonl')
  for (const task of plan.tasks) appendEvent(logPath, { type: 'task_added', task })
  const byName = new Map(plan.tools.map((t) => [t.name, t]))
  const running = new Set()
  const outputs = Object.create(null)
  const needed = new Set(plan.tasks.flatMap((t) => t.dependsOn ?? []))
  signal?.addEventListener('abort', () => { for (const run of running) run.stop() })
  const timeoutMs = plan.minutes * 60000

  const finish = async (run) => {
    running.add(run)
    const res = await run.done
    running.delete(run)
    return res
  }

  /** Runs once the tool ended well. A task that does not pass keeps its work and is not run again. */
  const verify = async (task, cwd, base) => {
    // Read before the check runs: files the check creates are not the tool's work.
    const changed = changedFiles(cwd, base)
    const outside = task.files && changed ? outOfScope(scopeOf(task.files), changed) : null
    let check = null
    if (task.check) {
      const [bin, ...args] = task.check
      const output = join(dir, `${task.id}-${task.attempts || 1}.check.log`)
      onCheck(task)
      const res = await finish(startCliAdapter({ bin, args, timeoutMs, cwd, logPath: output }))
      if (signal?.aborted) return { ok: false, error: 'stopped by you' }
      check = { ok: res.ok, error: res.error, output }
    }
    appendEvent(logPath, { type: 'task_checked', taskId: task.id, folder: cwd, check, changed: changed?.length ?? null, outside })
    const ok = (!check || check.ok) && (!task.files || outside?.length === 0)
    // Without details: triage reads this text, and words like "killed" or "quota" would start the task again.
    return ok ? { ok } : { ok, error: 'its result did not pass' }
  }

  const executeTask = async (task, { harness, cwd, base, branch }) => {
    if (signal?.aborted) return { ok: false, error: 'stopped by you' }
    const tool = byName.get(harness)
    const output = join(dir, `${task.id}-${task.attempts || 1}.log`)
    outputs[task.id] = output
    onStart(task, harness)
    const res = await finish(tool.start
      ? tool.start({ taskId: task.id, prompt: task.prompt, folder: cwd, timeoutMs, logPath: output })
      // A function, so that "$&" in a prompt stays as written.
      : startCliAdapter({ bin: tool.bin, args: tool.args.map((a) => a.replaceAll('{prompt}', () => task.prompt)), timeoutMs, cwd, logPath: output }))
    const answer = signal?.aborted ? { ok: false, error: 'stopped by you' }
      // What the tool printed last says whether it ran out of quota or needs a login.
      : res.ok || res.failureKind ? res : { ...res, error: `${res.error}${res.stdout ? `: ${res.stdout.slice(-600)}` : ''}` }
    onEnd(task, harness, answer)
    if (!answer.ok) return answer
    // Saved before the check runs, like the list of changed files, but put on the branch only if it passes.
    const saved = !needed.has(task.id) ? null
      : parkedCommits(cwd, base)?.length ? { ok: false, error: 'it left commits on another branch' }
        : saveWork(cwd, base, `${task.title}\n\nWork of the task ${task.id}, saved by turnmesh run.`)
    const verdict = task.check || task.files ? await verify(task, cwd, base) : { ok: true }
    if (!verdict.ok) return verdict
    if (!saved) return answer
    if (saved.ok && landWork(cwd, branch, saved.commit)) return { ...answer, commit: saved.commit }
    return { ok: false, error: `its work could not be handed on: ${saved.error ?? 'git could not move its branch'}` }
  }

  const capacity = Object.fromEntries(plan.tools.map((t) => [t.name, t.capacity]))
  const { finalState } = await runLoop({
    logPath,
    snapshotPath: join(dir, 'snapshot.json'),
    executeTask,
    repoDir: project.top,
    baseRef: project.head,
    worktreeBaseDir: join(dir, 'work'),
    maxTicks: plan.tasks.length * 4 + 4,
    config: {
      harnesses: [...byName.keys()],
      capacity,
      wip: plan.tools.reduce((sum, t) => sum + t.capacity, 0),
      adaptiveChunking: false,
      // The tool and its check are stopped first, so the loop never gives up on one still running.
      staleActiveSec: plan.minutes * 120 + 60
    },
    budgetsProvider: (state, now) => Object.fromEntries([...byName.keys()].map((name) => {
      const out = state.availability?.[name]
      const closed = out?.available === false && !(Date.parse(out.until) <= now)
      return [name, closed ? { ...OPEN, available: false, resetAt: out.until } : OPEN]
    }))
  })

  const work = Object.create(null)
  const verdicts = Object.create(null)
  for (const line of readFileSync(logPath, 'utf8').split('\n').filter(Boolean)) {
    const event = JSON.parse(line)
    if (event.work) (work[event.taskId] ??= []).push(event.work)
    if (event.type === 'task_checked') verdicts[event.taskId] = { folder: event.folder, check: event.check, changed: event.changed, outside: event.outside }
  }
  const byId = new Map(finalState.tasks.map((t) => [t.id, t]))
  const unmet = (t) => t.attempts ? [] : t.dependsOn.map((id) => byId.get(id)).filter((dep) => dep.status !== 'concluida')
    .map((dep) => `${dep.id} ${dep.block === 'stopped by you' ? 'was stopped' : dep.attempts ? 'failed' : 'was not started'}`)
  // A task no tool could take says why, rather than only that it never started.
  const closed = [...byName.keys()].every((name) => finalState.availability?.[name]?.available === false)
  const idle = `it was never started${closed ? `, because ${[...byName.keys()].join(' and ')} ran out of quota` : ''}`
  const results = finalState.tasks.map((t) => ({
    id: t.id,
    ok: t.status === 'concluida',
    tool: t.harness ?? null,
    reason: t.status === 'concluida' ? null : t.block || (unmet(t).length ? `it was not started, because ${unmet(t).join(' and ')}` : idle),
    work: work[t.id] ?? [],
    output: outputs[t.id] ?? null,
    verdict: verdicts[t.id] ?? null
  }))
  return { dir, results }
}
