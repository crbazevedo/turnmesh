#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { runCliAdapter } from './adapters.mjs'
import { computeAnalytics } from './analytics.mjs'
import { takeConnection, URL_VAR } from './antigravity.mjs'
import { createJsonExclusive, readJsonSafe, writeJsonAtomic } from './atomic.mjs'
import { decide, KEY_NAME as DECIDE_KEY, loadDecisions } from './decide.mjs'
import { evaluateHarnessBudget, readResetTime } from './budget.mjs'
import { evaluateEvents } from './eval.mjs'
import { appendEvent, projectState, readEvents } from './events.mjs'
import { recordDiscovery } from './discovery.mjs'
import { formatDoctor, quote } from './doctor.mjs'
import { findTools, PLACEHOLDER, writeStarter } from './init.mjs'
import { sampleDraft, guidance, formatDraft, findInstalled, formatFound, formatOnboard, formatQuestion, onboard, parseAnswer } from './onboard.mjs'
import { applyIntakeDecision, assessRoadmapImpact, createBugReport, createIntakeProposal, prioritizeBugs, shouldTriggerProactive } from './intake.mjs'
import { countOutstanding, evaluateLoopPolicy } from './loop-policy.mjs'
import { errandRotation, loopHealth } from './loop-health.mjs'
import { measureLoops } from './loop-metrics.mjs'
import { measureUtilization, planSlots } from './slots.mjs'
import { stepOuterLoopDriver } from './loop-driver.mjs'
import { evaluateOuterLoops, PRESET_MODES, recommendPreset, resolveOuterLoops } from './outer-loops.mjs'
import { checkReadme } from './readme-check.mjs'
import { projectRoadmap, renderBacklogMarkdown, validateRoadmap } from './roadmap.mjs'
import { runQaScenario, summarizeQaResults, validateQaScenario } from './qa.mjs'
import { externalReviewCommand, loadReviewConfig, readKey, reviewersNow } from './external-review.mjs'
import { observerOptions } from './panel-observer.mjs'
import { checkStateDir, createPanel, writeSample } from './panel.mjs'
import { computeWaveDigest } from './retro.mjs'
import { LeaseError, changeTasks, claimCoordinator, coordinatorStatus, currentLease, handoffCut, recordEvents, statePaths, withStateLock, writerAvailability } from './coordinator.mjs'
import { SILENCE_DEFAULTS, recoveryPending, assessCycle, assessSession, assessSilence, buildBrief, projectHandoff, silenceStep } from './handoff.mjs'
import { admitTask, checkLanding, outOfScope, scopesOverlap } from './contract.mjs'
import { branchChanges, changedSince, landGate, titleStories } from './land-gate.mjs'
import { owedReviews, recordOutcome, summarizeOutcomes, validateOutcome } from './outcome.mjs'
import { parseReview, triageReview } from './review.mjs'
import { createPlanning, createRetro, isRitualId, loadRituals, nextRitualSeq, openActions, parseRetrosMarkdown, renderRitualMarkdown, ritualsDue, validateRitual } from './rituals.mjs'
import { saveGhHistory } from './gh-history.mjs'
import { validateStagingEnv, validateSyntheticUserPolicy } from './staging.mjs'
import { createMetaTask } from './task-types.mjs'
import { listCatalog, matchTaskToAgents } from './archetypes.mjs'
import { deriveDispatchState, planMultiHarnessDispatch } from './dispatch-policy.mjs'
import { auditOuterLoops, resolveNodeDispatchEnvelope, resolveOuterLoopFsms, stepLoopFsm, validateLoopFsm } from './loop-fsm.mjs'
import { loadOuterLoopFsms, planProactiveCascade } from './workflow-loader.mjs'
import { prescribeStoryPlan } from './story-archetypes.mjs'
import { readFileSync } from 'node:fs'
import { addFailureMode, diagnoseSymptom, TOPOLOGY } from './rca.mjs'
import { refillCandidates } from './refill.mjs'
import { findProgram, inspectProject, planRun, readStories, runTasks } from './run.mjs'
import { runLoop } from './runner.mjs'
import { planTick, nextWakeup } from './scheduler.mjs'
import { checkReleaseReadiness, runDoctor } from './sdlc.mjs'

const DEFAULT_DECISIONS = fileURLToPath(new URL('../kb/decisions.json', import.meta.url))
const DEFAULT_KB = fileURLToPath(new URL('../kb/failure-modes.json', import.meta.url))
const DEFAULT_OUTER_LOOPS_YAML = fileURLToPath(new URL('../workflows/outer-loops.yaml', import.meta.url))

/** Stops with a message instead of answering about something that was not read or understood. */
function fail(message, code = 1) {
  console.error(message)
  process.exit(code)
}

/** A JSON error quotes the input, line breaks included. */
const oneLine = (text) => text.replace(/\s+/g, ' ')

/** Text of a file. The error names the file. */
function readText(file) {
  try { return readFileSync(file, 'utf8') } catch (err) { throw new Error(`Could not read ${file}: ${oneLine(err.message)}`) }
}

/** Value of a JSON text. The error names where it came from: a file, or an argument as the usage calls it. */
function parseJson(text, name) {
  try { return JSON.parse(text) } catch (err) { throw new Error(`Could not read ${name}: ${oneLine(err.message)}`) }
}

const readJson = (file) => parseJson(readText(file), file)

/** Stops with the message when input cannot be read. Wrap only the reading, so that a bug elsewhere keeps its stack trace. */
function orFail(read, code) {
  try { return read() } catch (err) { return fail(err.message, code) }
}

/** Value of an option, or null when it was not given. Given without a value is an error. */
function optValue(name) {
  const i = process.argv.indexOf(name)
  if (i === -1) return null
  const value = process.argv[i + 1]
  return !value || value.startsWith('--') ? fail(`Missing value for ${name}`) : value
}

/** Events of a log. Read only once, since the log may be a pipe. */
function logEvents(file, options, code) {
  try { return readEvents(file, options) } catch (err) {
    if (!err.syscall) throw err
    return fail(`Could not read ${file}: ${oneLine(err.message)}`, code)
  }
}

/** Events of a log that must exist: a mistyped path is not an empty log. */
function readLog(file, options) {
  if (!file || !existsSync(file)) fail(file ? `No event log at ${file}` : 'Name the event log to read')
  return logEvents(file, options)
}

/** A beat counts only for the lease it was made under. The token itself is never stored. */
const leaseMark = (lease) => createHash('sha256').update(`${lease.current}:${lease.token ?? ''}`).digest('hex')
const beatFile = (dir) => join(dir, 'coordinator-alive.json')
const readBeat = (dir, lease) => {
  try {
    const beat = JSON.parse(readFileSync(beatFile(dir), 'utf8'))
    return beat.mark === leaseMark(lease) ? beat : null
  } catch { return null }
}

/** The coordinator says it is alive, and optionally how long it will be busy. */
function heartbeat(dir, { busyMin = null, token = process.env.TM_LEASE || null } = {}) {
  return withStateLock(dir, () => {
    const lease = writerAvailability(dir, token).coordinator
    if (!lease?.current) throw new Error('nobody holds the coordinator role')
    const now = Date.now()
    const busyUntil = busyMin ? now + Math.min(busyMin * 60000, SILENCE_DEFAULTS.longMs) : readBeat(dir, lease)?.busyUntil ?? null
    writeJsonAtomic(beatFile(dir), { mark: leaseMark(lease), at: now, busyUntil })
    return { harness: lease.current, at: new Date(now).toISOString(), busyUntil: busyUntil > now ? new Date(busyUntil).toISOString() : null }
  })
}

/** Looks for a silent coordinator and records what follows. The lease does not move here. */
function watchCoordinator(dir, limitMs) {
  const { log, availability, pointers } = statePaths(dir)
  return withStateLock(dir, () => {
    const lease = currentLease(dir)
    if (recoveryPending(lease)) return { coordinator: lease.current, status: 'recovery_pending', since: null, withdrawn: null, to: null }
    if (lease.deliveryPending) return { coordinator: lease.current, status: 'delivery_pending', since: null, withdrawn: null, to: null }
    const events = readEvents(log)
    const items = existsSync(pointers) ? readJson(pointers).items ?? [] : []
    const now = Date.now()
    const beat = readBeat(dir, lease)
    const took = events.filter((e) => e.type === 'handoff_concluded' && !e.rehearsal && e.to === lease.current)
    const silence = assessSilence({ harness: lease.current, seenAt: [beat?.at, ...took.map((e) => Date.parse(e.at))], busyUntil: beat?.busyUntil, tasks: items, now, limitMs })
    const known = existsSync(availability) ? readJson(availability).harnesses ?? {} : {}
    const candidates = Object.entries(known).map(([harness, h]) => ({
      ...h, harness, enabled: h.enabled !== false, start: h.start ?? 'manual',
      available: h.available !== false || readResetTime(h.until) !== null && readResetTime(h.until) <= now
    }))
    // A later rehearsal must not hide a real handoff that is still open.
    const handoff = projectHandoff(events.filter((e) => !(e.type === 'handoff_started' && e.rehearsal)))
    const step = silenceStep({ silence, from: lease.current, handoff, candidates, events, now })
    const since = silence.since === null ? null : new Date(silence.since).toISOString()
    const out = { coordinator: lease.current ?? null, status: silence.status, since, withdrawn: step.withdraw, to: step.to ?? null }
    const emit = []
    const cut = step.withdraw || step.to !== undefined ? handoffCut(dir) : null
    if (step.withdraw) emit.push({ type: 'handoff_failed', id: handoff.id, phase: 'start', error: `Withdrawn: ${step.withdraw}` }) // the panel reads this prefix
    if (step.to !== undefined) {
      const id = `HO-${randomUUID()}`
      emit.push({ type: 'handoff_started', id, from: lease.current, to: step.to, reason: 'coordinator_silent', silent: { harness: lease.current, since } })
      if (step.to === null) emit.push({ type: 'handoff_failed', id, phase: 'prepare', error: 'no successor available' })
      else {
        const expected = { ...cut, nextAction: 'resume_coordination' }
        out.brief = buildBrief({ id, from: lease.current, to: step.to, expected })
        emit.push({ type: 'handoff_step', id, phase: 'prepare', status: 'done', detail: `state at seq ${expected.lastSeq}` })
        emit.push({ type: 'handoff_step', id, phase: 'start', status: 'waiting', detail: `open a session in ${step.to} and give it the brief` })
      }
    }
    if (emit.length) {
      const high = Math.max(events.length, cut.lastSeq)
      if (!Number.isSafeInteger(high + emit.length)) throw new Error('handoff log sequence exhausted')
      if (events.at(-1)?.seq === undefined) emit[0].seq = high + 1
      recordEvents(dir, emit)
    }
    return out
  })
}

function runDemo({ json }) {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-demo-'))
  const log = join(dir, 'events.jsonl')
  const now = Date.parse('2026-12-23T13:30:00Z')
  const iso = (offsetMin) => new Date(now + offsetMin * 60000).toISOString()

  try {
    // Seed history so skill-aware router sees empirical performance
    appendEvent(log, { type: 'task_added', at: iso(-90), task: { id: 'hist-r1', title: 'Past review', kind: 'review', harness: 'claude', effort: 'S' } })
    appendEvent(log, { type: 'task_dispatched', at: iso(-89), taskId: 'hist-r1', harness: 'claude' })
    appendEvent(log, { type: 'task_completed', at: iso(-87), taskId: 'hist-r1', latencyMs: 120000, tokens: 45000 })

    // Live tasks: one oversized L task, one failed task that actually finished, one superseded task
    appendEvent(log, { type: 'task_added', at: iso(-20), task: { id: 'feat-auth', title: 'Auth refactor', kind: 'code', harness: 'claude', effort: 'L' } })
    appendEvent(log, { type: 'task_added', at: iso(-15), task: { id: 'rev-old', title: 'Review with stale failure', kind: 'review', harness: 'antigravity', effort: 'S', runId: 'run-42' } })
    appendEvent(log, { type: 'task_failed', at: iso(-10), taskId: 'rev-old', reason: 'Stopped, asking for BypassSandbox' })
    appendEvent(log, { type: 'task_added', at: iso(-12), task: { id: 'rev-dup', title: 'Superseded retry', kind: 'review', harness: 'antigravity', effort: 'S' } })
    appendEvent(log, { type: 'task_failed', at: iso(-9), taskId: 'rev-dup', reason: 'Superseded by another attempt.' })

    // Simulate Claude hitting its 5h window limit (so chunkPolicy = none; Antigravity is at 80% -> chunkPolicy = S)
    appendEvent(log, { type: 'harness_unavailable', at: iso(-5), harness: 'claude', reason: 'rate_limit', until: iso(15), window5hTokens: 18000000, window5hMessages: 320 })

    const state = projectState(readEvents(log))
    const budgets = {
      claude: evaluateHarnessBudget({ harness: 'claude', samples: [], limits: state.limits, availability: state.availability.claude, now }),
      antigravity: evaluateHarnessBudget({
        harness: 'antigravity',
        samples: [{ ts: now - 30 * 60000, total: 80000 }],
        limits: [{ at: iso(-200), harness: 'antigravity', event: 'hit_limit', window5hTokens: 100000, window5hMessages: 50 }],
        availability: { available: true },
        now
      })
    }

    const tick = planTick(
      state,
      { wip: 4, harnesses: ['claude', 'antigravity'], capacity: { claude: 2, antigravity: 3 } },
      { now, budgets, readTranscript: (t) => (t.runId === 'run-42' ? { ok: true, text: 'approved', steps: 12 } : null) }
    )
    for (const e of tick.emitted) appendEvent(log, { ...e, at: iso(0) })

    const finalEvents = readEvents(log)
    const finalState = projectState(finalEvents)
    const midState = projectState(readEvents(log, { upToSeq: 5 }))

    const summary = {
      demo: 'turnmesh',
      replayAtSeq5Tasks: midState.tasks.length,
      finalEvents: finalEvents.length,
      triageSummary: {
        totalIssues: tick.triage.totalIssues,
        byCategory: tick.triage.byCategory,
        autoRecoverable: tick.triage.autoRecoverable
      },
      adaptiveSplits: tick.splits,
      dispatchedCount: tick.launched,
      budgets: {
        claude: { available: budgets.claude.available, etaMin: budgets.claude.etaToAvailableMin, chunkPolicy: budgets.claude.chunkPolicy },
        antigravity: { available: budgets.antigravity.available, estimatedPct: budgets.antigravity.window5h.estimatedPct, chunkPolicy: budgets.antigravity.chunkPolicy }
      },
      tasksFinal: finalState.tasks.map((t) => ({ id: t.id, status: t.status, harness: t.harness, effort: t.effort, parentId: t.parentId || null }))
    }
    console.log(json ? JSON.stringify(summary, null, 2) : demoText(summary))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The demo in plain words. Its figures are those of `--json`. */
function demoText({ triageSummary, replayAtSeq5Tasks, finalEvents, budgets, tasksFinal }) {
  const parts = tasksFinal.filter((t) => t.parentId)
  const begun = parts.find((t) => t.status === 'em_curso')
  return [
    'TurnMesh demo: a rehearsed outage, on sample tasks. No AI tool is started and no account is used.',
    '',
    'What happened (antigravity is an app: `run` reaches it only through a local bridge that you supply, see "Antigravity" in the README)',
    `  - Outage: claude hit its usage limit, and is due back in ${budgets.claude.etaMin} minutes.`,
    `  - Work split: a large task, ${begun.parentId}, became ${parts.length} small ones. antigravity, at an estimated ${budgets.antigravity.estimatedPct}% of its own limit, started ${begun.id}; the others wait.`,
    `  - No work redone: ${triageSummary.byCategory.reconciled_completed ?? 0} task marked as failed had in fact finished; ${triageSummary.byCategory.superseded ?? 0} already replaced was archived.`,
    `  - State rebuilt from the log: its ${finalEvents} events give all ${tasksFinal.length} tasks, and its first 5 give the ${replayAtSeq5Tasks} there were then.`,
    '',
    'Why it matters',
    '  Work can go on when one tool stops, and what happened is on record, not only in a chat that may be lost.',
    '',
    `The same run as data: ${shortSelf()} demo --json`,
    `What works on this machine: ${shortSelf()} doctor`
  ].join('\n')
}

/** `repo` is a checkout of another repository; the story still comes from this roadmap. */
function gateStory(story, base, repo) {
  const outcome = story.execution?.outcome
  return landGate({ taskId: story.id, contract: story.contract, outcome, changes: branchChanges(base, repo), changedSinceReview: changedSince(outcome?.commit, base, repo), ...(repo && { bookkeeping: [] }) })
}

function runRituals(args) {
  const usage = 'Usage: turnmesh rituals <list | show <id> [--md] | validate | import-retros [RETROS.md] | new-retro [--prs <file>] [--pointers <file>] | new-planning [--write] | due [--prs <file>] [--write] | open-actions | add <file>> [--dir rituals] [--retros <file>] [--roadmap <file>]'
  const flags = {}
  const rest = []
  for (let i = 0; i < args.length; i++) {
    if (['--write', '--md'].includes(args[i])) flags[args[i]] = true
    else if (args[i].startsWith('--')) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Missing value for ${args[i]}`)
      flags[args[i]] = args[++i]
    } else rest.push(args[i])
  }
  const repoFile = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url))
  // A plain list, or the file `gh-history` writes.
  const readPrs = () => {
    if (!flags['--prs']) return []
    const data = readJson(flags['--prs'])
    const prs = Array.isArray(data) ? data : data?.prs
    if (!Array.isArray(prs)) throw new Error(`${flags['--prs']} has no pull request list`)
    return prs
  }
  const dir = flags['--dir'] || repoFile('rituals')
  const [sub, arg] = rest
  // Only a command that writes a record may start a new folder.
  const writes = sub === 'add' || (flags['--write'] && ['import-retros', 'new-planning', 'due'].includes(sub))
  if (sub && sub !== 'import-retros' && !writes && !existsSync(dir)) throw new Error(`no such folder: ${dir}`)
  const { rituals, warnings } = loadRituals(dir)
  const print = (value) => console.log(JSON.stringify(value, null, 2))

  // Records are immutable once written: re-running never overwrites history.
  const save = (ritual, { log = false } = {}) => {
    const check = validateRitual(ritual)
    if (!check.ok) throw new Error(`Invalid ritual ${ritual?.id}: ${check.errors.join('; ')}`)
    const file = join(dir, `${ritual.id}.json`)
    if (existsSync(file)) return false
    // Log first and only once, so a failure at either step can simply be retried.
    const retros = flags['--retros'] || (flags['--dir'] ? null : repoFile('RETROS.md'))
    if (log && retros && ritual.type === 'retro') {
      const seen = existsSync(retros) && readText(retros).includes(`\n## Retro ${ritual.id.split('-')[1]} `)
      if (!seen) appendFileSync(retros, `\n${renderRitualMarkdown(ritual)}`)
    }
    return createJsonExclusive(file, ritual)
  }
  const finish = (ritual) => {
    if (flags['--write']) {
      if (!save(ritual, { log: true })) throw new Error(`${ritual.id} already exists`)
    }
    print(ritual)
  }

  if (sub === 'list') {
    print(rituals.map((r) => ({ id: r.id, at: r.at, title: r.title, summary: r.summary, actionsOpen: r.actions.filter((a) => a.status === 'open').length })))
  } else if (sub === 'show' && isRitualId(arg)) {
    const ritual = rituals.find((r) => r.id === arg)
    if (!ritual) throw new Error(`Ritual not found: ${arg}`)
    if (flags['--md']) process.stdout.write(renderRitualMarkdown(ritual))
    else print(ritual)
  } else if (sub === 'validate') {
    print({ ok: warnings.length === 0, count: rituals.length, warnings })
    if (warnings.length) process.exitCode = 1
  } else if (sub === 'import-retros') {
    const source = arg || repoFile('RETROS.md')
    const parsed = parseRetrosMarkdown(readText(source))
    if (!parsed.length) throw new Error(`no retro found in ${source}`)
    print(flags['--write'] ? parsed.map((r) => ({ id: r.id, written: save(r) })) : parsed)
  } else if (sub === 'new-retro') {
    if (flags['--write']) throw new Error('new-retro only drafts: fill in what went well or slipped, then run rituals add <file>')
    finish(createRetro({
      roadmap: readJson(flags['--roadmap'] || repoFile('roadmap.json')),
      prs: readPrs(),
      pointers: flags['--pointers'] ? readJson(flags['--pointers']) : null,
      previous: rituals.find((r) => r.type === 'retro') || null,
      seq: nextRitualSeq(rituals, 'retro')
    }))
  } else if (sub === 'new-planning') {
    finish(createPlanning({ roadmap: readJson(flags['--roadmap'] || repoFile('roadmap.json')), seq: nextRitualSeq(rituals, 'planning') }))
  } else if (sub === 'due') {
    const roadmap = readJson(flags['--roadmap'] || repoFile('roadmap.json'))
    const due = ritualsDue({ rituals, roadmap, prs: readPrs() })
    // A planning only states facts, so it can be recorded unattended. A retro needs someone's judgment.
    if (flags['--write'] && due.some((d) => d.type === 'planning')) {
      const planning = createPlanning({ roadmap, seq: nextRitualSeq(rituals, 'planning') })
      if (!save(planning)) throw new Error(`${planning.id} already exists`)
      due.find((d) => d.type === 'planning').recorded = planning.id
    }
    if (!existsSync(dir)) throw new Error(`no such folder, and nothing to record in a new one: ${dir}`)
    print({ due })
  } else if (sub === 'open-actions') {
    if (warnings.length) console.error(`Ignored ${warnings.length} invalid ritual record(s); run rituals validate for details`)
    print(openActions(rituals, readJson(flags['--roadmap'] || repoFile('roadmap.json')).stories))
  } else if (sub === 'add' && arg) {
    flags['--write'] = true
    finish(readJson(arg))
  } else {
    throw new Error(usage)
  }
}

/** `turnmesh init [tasks.json]`: which AI tools are installed, and a first task file for them. */
function initTasks(args) {
  const [file = 'tasks.json'] = args
  if (!file || file.startsWith('-') || args.length > 1) fail('Usage: turnmesh init [tasks.json]')
  const tools = findTools()
  for (const t of tools) console.log(`${t.name}: ${t.path ?? 'not found'}`)
  const found = tools.filter((t) => t.path)
  const ready = found.filter((t) => t.preset).map((t) => t.name)
  const unknown = found.filter((t) => !t.preset).map((t) => t.name)
  const known = tools.filter((t) => t.preset).map((t) => t.name).join(' or ')
  if (ready.length) {
    for (const name of unknown) console.log(`${name} is left out: its command line is not known. To use it, add it to "tools" in a task file, with "bin" and "args".`)
  }
  const names = ready.length ? ready : unknown.length ? unknown : [PLACEHOLDER]
  if (!orFail(() => writeStarter(file, names))) fail(`${file} already exists and was left as it was. For another name: turnmesh init <file>`)

  if (ready.length) console.log(`\nWrote ${file}, with one example task: replace its "prompt" with your own.`)
  else {
    console.log(`\nWrote ${file}, but \`run\` will refuse it until you fill it in: ${unknown.length ? `the command line of ${unknown.join(', ')} is not known` : 'no AI tool was found'}.`)
    console.log(`In ${file}, under "tools":`)
    if (!unknown.length) console.log(`  - rename "${PLACEHOLDER}" to the name of your tool, and set "bin" to the program that starts it`)
    console.log(`  - ${unknown.length ? `for ${unknown.map((name) => `"${name}"`).join(', ')}, ` : ''}fill "args" with the arguments that make the tool do one task and exit, with {prompt} where the task text goes, as in ["<option>", "{prompt}"]; the tool's own help lists its options`)
    if (unknown.length > 1) console.log('  - delete any tool you will not use')
    console.log(`Under "tasks", replace the example "prompt" with your own.\nOr install ${known}, delete ${file} and run init again.`)
  }
  console.log(`${ready.length ? 'Next' : 'Then'}, inside your project, to see the plan: ${selfCommand()} run ${quote(resolve(file))}`)
}

// In a clone, `turnmesh` is not a command.
const selfCommand = (path = process.argv[1]) => findProgram('turnmesh') ? 'turnmesh' : `node ${quote(path)}`

// Inside the clone, the short path is the one the documents use.
function shortSelf() {
  const inside = relative(process.cwd(), process.argv[1])
  return selfCommand(inside.startsWith('..') ? process.argv[1] : inside)
}

/** `turnmesh doctor [events.jsonl] [--json]` */
function doctor(args) {
  const files = args.filter((a) => a !== '--json')
  if (files.length > 1 || files.some((a) => !a || a.startsWith('-'))) fail('Usage: turnmesh doctor [events.jsonl] [--json]')
  const report = runDoctor({ log: files[0] ?? null, self: shortSelf() })
  console.log(args.includes('--json') ? JSON.stringify(report, null, 2) : formatDoctor(report, { home: homedir() }))
  if (!report.ok) process.exitCode = 1
}

/** One line from the terminal, or null when it was closed without an answer. */
function ask(question) {
  const lines = createInterface({ input: process.stdin, output: process.stderr })
  return new Promise((done) => {
    lines.on('close', () => done(null))
    lines.question(question, (answer) => { done(answer); lines.close() })
  })
}

function localTips(action) {
  const home = homedir()
  if (!isAbsolute(home)) {
    if (action) fail('A local tip choice needs an absolute home folder.')
    return guidance({})
  }
  const marker = name => join(home, '.turnmesh', 'first-use', name + '.json')
  if (action) {
    try { createJsonExclusive(marker(action), { at: Date.now() }) }
    catch { fail('Cannot save this local tip choice.') }
  }
  return guidance({ start: readJsonSafe(marker('start'))?.at,
    dismissed: existsSync(marker('dismiss')), optOut: existsSync(marker('off')) })
}

/** `turnmesh onboard [--preview personal|build] [--tips start|dismiss|off] [--disabled <names>] [--have <names>] [--also <folder>]... [--log <events.jsonl>] [--json]` */
async function runOnboard(args) {
  // An argument that is not understood is not repeated: it could be a key.
  const usage = 'Usage: turnmesh onboard [--preview personal|build] [--tips start|dismiss|off] [--disabled <names>] [--have <names|none>] [--also <folder>]... [--log <events.jsonl>] [--json]'
  const given = { '--preview': [], '--tips': [], '--disabled': [], '--have': [], '--also': [], '--log': [] }
  let json = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') json = true
    else if (Object.hasOwn(given, args[i]) && args[i + 1] && !args[i + 1].startsWith('--')) given[args[i]].push(args[++i])
    else fail(usage)
  }
  const [mode] = given['--preview']
  const [action] = given['--tips']
  if (given['--preview'].length > 1 || given['--tips'].length > 1 ||
      (mode && !['personal', 'build'].includes(mode)) ||
      (action && (!mode || !['start', 'dismiss', 'off'].includes(action)))) fail(usage)
  const disabled = given['--disabled'].flatMap(s => orFail(() => parseAnswer(s)))
  const also = given['--also']
  if (also.some((dir) => !existsSync(dir) || !statSync(dir).isDirectory())) fail('--also needs a folder that exists')
  let have = given['--have'].length ? orFail(() => parseAnswer(given['--have'].join(','))) : null
  const events = given['--log'].length ? readLog(given['--log'].at(-1)) : null
  const tools = findInstalled({ also }).map(t => disabled.includes(t.name) ? { ...t, enabled: false } : t)
  for (const name of disabled) if (!tools.some(t => t.name === name)) tools.push({ name, enabled: false })
  const tips = mode && localTips(action)
  if (have === null) {
    const shown = `${formatFound(tools)}\n\n${formatQuestion()}`
    // With nobody to type, say how to answer instead of waiting or guessing.
    if (json || !process.stdin.isTTY) {
      console.log(json
        ? JSON.stringify({ found: tools, question: formatQuestion(), answerWith: '--have', ...(mode && { tips }) }, null, 2)
        : `${shown}\n\nAnswer by running it again with --have, for example: ${shortSelf()} onboard --have claude,grok`)
      return
    }
    console.log(shown)
    const answer = await ask('\nNumbers or names, or "none" (never a key): ')
    if (answer === null) fail('\nNo answer, so nothing was checked.')
    have = orFail(() => parseAnswer(answer))
    console.log('')
  } else if (!json) console.log(`${formatFound(tools)}\n`)
  const report = onboard({ have, tools, also, events })
  if (mode) {
    report.tips = localTips()
    report.draft = sampleDraft(mode, have[0], tools, disabled)
    if (!json) console.log(formatDraft(report) + '\n')
  }
  console.log(json
    ? JSON.stringify({ found: tools, ...report }, null, 2)
    : `${formatOnboard(report)}\nHere, TurnMesh commands such as \`doctor\` are typed after: ${shortSelf()}`)
}

/** `turnmesh run <tasks.json> [--yes]`: the user's own tasks, on the project in the current folder. */
async function runUserTasks(args) {
  const file = args.find((a) => !a.startsWith('-'))
  if (!file || args.some((a) => a !== file && a !== '--yes')) fail('Usage: turnmesh run <tasks.json> [--yes]')
  const input = orFail(() => readJson(file))
  // Taken before anything is started (git included), so that nothing inherits them.
  const antigravity = takeConnection()
  const project = inspectProject(process.cwd())
  const plan = planRun(input, { antigravity, roadmap: () => readStories(project) })
  if (!plan.ok) fail(`${file} cannot run:\n${plan.errors.map((e) => `- ${e}`).join('\n')}`)
  if (!project.ok) fail(`Cannot run here: ${project.error}`)

  console.log(`Project: ${project.top} at commit ${project.head.slice(0, 7)}`)
  if (project.dirty) console.log('Your uncommitted changes are not included: the work starts from the last commit.')
  for (const t of plan.tools) console.log(`Tool: ${t.name}, up to ${t.capacity} at once: ${t.start ? `the address in ${URL_VAR}` : `${t.bin} ${t.args.join(' ')}`}`)
  for (const t of plan.tasks) {
    console.log(`Task: ${t.id}: ${t.title}`)
    if (t.dependsOn) console.log(`      starts after, and from the work of: ${t.dependsOn.join(', ')}`)
    if (t.check) console.log(`      check: ${t.check.join(' ')}`)
    if (t.files) console.log(`      may change: ${t.files.join(', ') || 'nothing'}`)
  }
  // Every task comes after those it depends on.
  const under = new Map()
  for (const { id, dependsOn = [] } of plan.tasks) under.set(id, new Set(dependsOn.flatMap((dep) => [dep, ...under.get(dep)])))
  for (const [i, a] of plan.tasks.entries()) for (const b of plan.tasks.slice(i + 1)) {
    if (a.files && b.files && !under.get(b.id).has(a.id) && scopesOverlap(a.files, b.files)) console.log(`Note: ${a.id} and ${b.id} may change the same files. Each has its own copy, so their changes may conflict when you combine them.`)
  }
  if (!args.includes('--yes')) {
    console.log(`\nNothing was started. Each task would run in its own copy of the project, for up to ${plan.minutes} minutes${plan.tasks.some((t) => t.check) ? ', and its check for as long again' : ''}, on your own accounts for these tools.\nTo start: turnmesh run ${file} --yes`)
    return
  }

  const stop = new AbortController()
  const onSignal = () => stop.abort()
  // Closing the terminal sends SIGHUP.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const s of signals) process.on(s, onSignal)
  console.log('')
  const { dir, results } = await runTasks(plan, project, {
    signal: stop.signal,
    onStart: (task, tool) => console.log(`started  ${task.id} (${tool})`),
    onEnd: (task, tool, res) => console.log(`${res.ok ? 'finished' : 'stopped '} ${task.id} (${tool})`),
    onCheck: (task) => console.log(`checking ${task.id}`)
  })
  for (const s of signals) process.off(s, onSignal)
  console.log('')
  for (const r of results) {
    console.log(`${r.ok ? 'DONE  ' : 'FAILED'} ${r.id}${r.ok ? '' : `: ${r.reason.split('\n').at(-1).slice(0, 300)}`}`)
    const { folder, check, changed, outside } = r.verdict ?? {}
    // A folder can be kept only for what the check left in it. Earlier tries have their own folders.
    const onlyCheck = (w) => check && changed === 0 && w.path === folder
    for (const w of r.work) {
      if (w.path) console.log(`       ${onlyCheck(w) ? 'left by the check' : 'changes'} in ${w.path}`)
      if (w.branches.length) console.log(`       branch ${w.branches.join(', ')}`)
    }
    if (r.work.length ? r.work.every(onlyCheck) : r.ok) console.log('       changed no files')
    if (check) console.log(`       check ${check.ok ? 'passed' : `did not pass: ${check.error}`}\n       what the check said: ${check.output}`)
    if (outside) console.log(`       changed outside its list: ${outside.slice(0, 20).map((f) => JSON.stringify(f)).join(', ') || 'nothing'}${outside.length > 20 ? ` and ${outside.length - 20} more` : ''}`)
    else if (r.verdict && changed === null) console.log('       which files it changed could not be read')
    if (r.ok && !(check && outside)) console.log(`       not checked: ${[!check && 'no "check" command', !outside && 'no "files" list'].filter(Boolean).join(', ')}`)
    if (r.output) console.log(`       what it said: ${r.output}`)
  }
  console.log(`\nYour own files were not touched. Log: ${join(dir, 'events.jsonl')}`)
  if (results.some((r) => !r.ok)) process.exitCode = 1
}

async function runSoak() {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-soak-'))
  const repo = join(dir, 'repo')
  const wtBase = join(dir, 'worktrees')
  const log = join(dir, 'events.jsonl')
  const snapshot = join(dir, 'snapshot.json')

  try {
    spawnSync('git', ['init', '-b', 'main', repo], { encoding: 'utf8' })
    spawnSync('git', ['config', 'user.email', 'turnmesh@local'], { cwd: repo, encoding: 'utf8' })
    spawnSync('git', ['config', 'user.name', 'TurnMesh'], { cwd: repo, encoding: 'utf8' })
    writeFileSync(join(repo, 'README.md'), '# soak\n', 'utf8')
    spawnSync('git', ['add', '.'], { cwd: repo, encoding: 'utf8' })
    spawnSync('git', ['commit', '-m', 'init'], { cwd: repo, encoding: 'utf8' })

    appendEvent(log, { type: 'task_added', task: { id: 'feat-core', title: 'Core feature', kind: 'code', effort: 'L' } })
    appendEvent(log, { type: 'task_added', task: { id: 'rev-1', title: 'Review A', kind: 'review', effort: 'S' } })
    appendEvent(log, { type: 'task_added', task: { id: 'rev-2', title: 'Review B', kind: 'review', effort: 'S' } })

    const out = await runLoop({
      logPath: log,
      snapshotPath: snapshot,
      repoDir: repo,
      worktreeBaseDir: wtBase,
      maxTicks: 8,
      config: {
        wip: 3,
        harnesses: ['claude', 'antigravity'],
        capacity: { claude: 2, antigravity: 2 },
        adaptiveChunking: true,
        defaultCooldownMs: 60000
      },
      budgetsProvider: (state, now) => ({
        claude: evaluateHarnessBudget({ harness: 'claude', samples: null, limits: state.limits, availability: state.availability.claude, now }),
        antigravity: evaluateHarnessBudget({
          harness: 'antigravity',
          samples: [{ ts: now - 10 * 60000, total: 80000 }],
          limits: [{ at: new Date(now - 3600000).toISOString(), harness: 'antigravity', event: 'hit_limit', window5hTokens: 100000 }],
          availability: state.availability.antigravity,
          now
        })
      }),
      executeTask: async (task, { harness, cwd }) => {
        // Real subprocess inside isolated git worktree!
        const script = harness === 'claude' && task.id === 'rev-1' && (task.attempts || 1) === 1
          ? "console.error('You hit your 5-hour limit'); process.exit(1)"
          : `console.log(JSON.stringify({ ok: true, id: ${JSON.stringify(task.id)}, harness: ${JSON.stringify(harness)}, cwd: process.cwd() }))`
        const res = runCliAdapter({ bin: process.execPath, args: ['-e', script], cwd, timeoutMs: 10000 })
        return { ...res, tokens: res.ok ? 2500 : 0 }
      }
    })

    const evalScore = evaluateEvents(readEvents(log))
    console.log(JSON.stringify({
      soak: 'turnmesh',
      ticks: out.ticks,
      totalDispatched: out.totalDispatched,
      eval: evalScore,
      tasksFinal: out.finalState.tasks.map((t) => ({ id: t.id, status: t.status, harness: t.harness, attempts: t.attempts, parentId: t.parentId || null }))
    }, null, 2))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const cmd = process.argv[2] || 'help'
if (cmd === 'demo') {
  runDemo({ json: process.argv.includes('--json') })
} else if (cmd === 'soak') {
  await runSoak()
} else if (cmd === 'run-eval') {
  console.log(JSON.stringify(evaluateEvents(readLog(process.argv[3])), null, 2))
} else if (cmd === 'topology') {
  console.log(JSON.stringify(TOPOLOGY, null, 2))
} else if (cmd === 'rca') {
  const archetype = optValue('--archetype')
  const symptom = process.argv.slice(3).filter((a, i, arr) => a !== '--archetype' && arr[i - 1] !== '--archetype').join(' ')
  console.log(JSON.stringify(diagnoseSymptom({ symptom, archetype, kbPath: DEFAULT_KB }), null, 2))
} else if (cmd === 'kb-add') {
  const raw = process.argv.slice(3).join(' ')
  const mode = orFail(() => parseJson(raw, '<json>'))
  console.log(JSON.stringify(addFailureMode(DEFAULT_KB, mode), null, 2))
} else if (cmd === 'replay') {
  const at = optValue('--at')
  if (at !== null && !/^\d+$/.test(at)) fail(`--at needs an event number, not "${at}"`)
  console.log(JSON.stringify(projectState(readLog(process.argv[3], { upToSeq: at === null ? null : Number(at) })), null, 2))
} else if (cmd === 'init') {
  initTasks(process.argv.slice(3))
} else if (cmd === 'onboard') {
  await runOnboard(process.argv.slice(3))
} else if (cmd === 'run') {
  await runUserTasks(process.argv.slice(3))
} else if (cmd === 'doctor') {
  doctor(process.argv.slice(3))
} else if (cmd === 'release-check') {
  const dir = process.argv[3] || process.cwd()
  const report = checkReleaseReadiness(dir)
  console.log(JSON.stringify(report, null, 2))
  if (!report.ok) process.exitCode = 1
} else if (cmd === 'intake-assess') {
  const payload = orFail(() => parseJson(process.argv[3] || '{}', '<json>'))
  const proposal = createIntakeProposal(payload.proposal || payload)
  const roadmap = Array.isArray(payload.roadmap) ? payload.roadmap : []
  console.log(JSON.stringify(assessRoadmapImpact(proposal, roadmap, payload.options || {}), null, 2))
} else if (cmd === 'intake-apply') {
  const payload = orFail(() => parseJson(process.argv[3] || '{}', '<json>'))
  const proposal = createIntakeProposal(payload.proposal)
  const roadmap = Array.isArray(payload.roadmap) ? payload.roadmap : []
  console.log(JSON.stringify(applyIntakeDecision(proposal, roadmap, payload.decision, payload.options || {}), null, 2))
} else if (cmd === 'proactive-check') {
  const payload = orFail(() => parseJson(process.argv[3] || '{}', '<json>'))
  console.log(JSON.stringify(shouldTriggerProactive(payload.state || payload, payload.options || {}), null, 2))
} else if (cmd === 'next-wakeup') {
  const payload = orFail(() => parseJson(process.argv[3] || '{}', '<json>'))
  console.log(JSON.stringify(nextWakeup(payload.state || payload, payload.config || {}, payload.env || {}), null, 2))
} else if (cmd === 'loop-policy') {
  const payload = orFail(() => parseJson(process.argv[3] || '{}', '<json>'))
  console.log(JSON.stringify(evaluateLoopPolicy(payload), null, 2))
} else if (cmd === 'loop') {
  const payload = orFail(() => parseJson(process.argv[3] || '{}', '<json>'))
  try {
    console.log(JSON.stringify(stepOuterLoopDriver(payload), null, 2))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
} else if (cmd === 'outer-loops') {
  const payload = orFail(() => parseJson(process.argv[3] || '{}', '<json>'))
  if (payload.listPresets) {
    console.log(JSON.stringify(PRESET_MODES, null, 2))
  } else if (payload.advise) {
    console.log(JSON.stringify(recommendPreset(payload), null, 2))
  } else if (payload.lastRunAt !== undefined || payload.now !== undefined || payload.eval === true) {
    console.log(JSON.stringify(evaluateOuterLoops(payload), null, 2))
  } else {
    console.log(JSON.stringify(resolveOuterLoops(payload.mode, payload.overrides), null, 2))
  }
} else if (cmd === 'roadmap') {
  const sub = process.argv[3] || 'project'
  if (!['validate', 'project', 'export-md'].includes(sub)) {
    console.error(`Unknown roadmap subcommand: ${sub}. Expected validate | project | export-md.`)
    process.exitCode = 1
  } else {
    const file = process.argv[4] || fileURLToPath(new URL('../roadmap.json', import.meta.url))
    let doc
    try {
      doc = JSON.parse(readFileSync(file, 'utf8'))
    } catch (err) {
      console.error(`Failed to read/parse roadmap file (${file}): ${oneLine(err.message)}`)
      process.exitCode = 1
    }
    if (doc !== undefined) {
      const validation = validateRoadmap(doc)
      if (sub === 'validate') {
        console.log(JSON.stringify(validation, null, 2))
        if (!validation.ok) process.exitCode = 1
      } else if (!validation.ok) {
        console.error(JSON.stringify(validation, null, 2))
        process.exitCode = 1
      } else if (sub === 'export-md') {
        process.stdout.write(renderBacklogMarkdown(doc))
      } else {
        console.log(JSON.stringify(projectRoadmap(doc), null, 2))
      }
    }
  }
} else if (cmd === 'qa') {
  const sub = process.argv[3] || 'validate'
  const file = process.argv[4]
  if (!['validate', 'run', 'report'].includes(sub) || !file) {
    console.error('Usage: turnmesh qa <validate|run|report> <file.json>')
    process.exitCode = 1
  } else {
    const scenario = orFail(() => readJson(file))
    if (sub === 'report') {
      const summary = summarizeQaResults(Array.isArray(scenario) ? scenario : [scenario])
      if (process.argv.includes('--md')) {
        const lines = [
          `## QA Report`,
          `- **Total:** ${summary.total} · **Passed:** ${summary.passed} · **Failed:** ${summary.failed} · **Pass Rate:** ${summary.passRate === null ? 'n/a' : `${Math.round(summary.passRate * 100)}%`}`,
          `- **Unique failure digests:** ${summary.uniqueDigests}`,
          ...summary.digests.map((d) => `  - \`${d.digest}\` (${d.count}x, ${d.scenarioId || 'unknown'}): ${d.sampleError}`)
        ]
        process.stdout.write(lines.join('\n') + '\n')
      } else {
        console.log(JSON.stringify(summary, null, 2))
      }
    } else if (sub === 'validate') {
      const res = validateQaScenario(scenario)
      console.log(JSON.stringify(res, null, 2))
      if (!res.ok) process.exitCode = 1
    } else {
      const emitIdx = process.argv.indexOf('--emit-bug')
      const emitBugArg = emitIdx !== -1 ? process.argv[emitIdx + 1] : null
      if (emitIdx !== -1 && (!emitBugArg || emitBugArg.startsWith('--'))) {
        console.error('Missing file path for --emit-bug')
        process.exitCode = 1
      } else {
      const emitBugPath = emitBugArg
      const emitBug = emitBugPath
        ? async ({ digest, scenarioId, stepIndex, error }) => {
            const bug = createBugReport({
              id: `QA-${digest.slice(0, 8).toUpperCase()}`,
              title: `QA failure in ${scenarioId} step ${stepIndex}`,
              severity: 'sev1',
              project: scenario.project || 'turnmesh',
              reproSteps: [`Run scenario ${scenarioId} (${file})`, `Fails at step ${stepIndex}`],
              expected: 'Scenario step passes without error',
              actual: error
            })
            writeFileSync(emitBugPath, JSON.stringify(bug, null, 2) + '\n', 'utf8')
          }
        : null
      let pw = null
      try {
        pw = await import('playwright')
      } catch {
        const res = await runQaScenario(scenario, { driver: null, emitBug })
        console.log(JSON.stringify({ ...res, hint: 'Install playwright as an optional peer to run UI steps.' }, null, 2))
        process.exitCode = res.exitCode
      }
      if (pw?.chromium) {
        let browser = null
        try {
          browser = await pw.chromium.launch({ headless: true })
          const page = await browser.newPage()
          const driver = {
            async run(step) {
              if (step.action === 'goto') await page.goto(step.target)
              else if (step.action === 'click') await page.click(step.target)
              else if (step.action === 'type') await page.fill(step.target, String(step.value ?? ''))
              else if (step.action === 'assertVisible') await page.locator(step.target).waitFor({ state: 'visible' })
              else if (step.action === 'assertText') {
                const txt = await page.locator(step.target).innerText()
                if (!txt.includes(String(step.value ?? ''))) throw new Error(`Expected "${step.value}" in "${txt}"`)
              } else if (step.action === 'waitIdle') await page.waitForLoadState('networkidle')
              else throw new Error(`Unsupported QA action: ${step.action}`)
            },
            async close() { if (browser) { await browser.close(); browser = null } }
          }
          const res = await runQaScenario(scenario, { driver, emitBug })
          console.log(JSON.stringify(res, null, 2))
          process.exitCode = res.exitCode
        } catch (err) {
          console.log(JSON.stringify({ ok: false, scenarioId: scenario?.id || null, error: String(err?.message || err), hint: 'Ensure Playwright Chromium browser is installed (npx playwright install chromium).' }, null, 2))
          process.exitCode = 1
        } finally {
          if (browser) { try { await browser.close() } catch { /* best-effort */ } }
        }
      } else if (pw) {
        const res = await runQaScenario(scenario, { driver: null, emitBug })
        console.log(JSON.stringify({ ...res, hint: 'Playwright module loaded without chromium launcher.' }, null, 2))
        process.exitCode = res.exitCode
      }
      }
    }
  }
} else if (cmd === 'gh-history') {
  const [file, ...repos] = process.argv.slice(3)
  try {
    if (!file) throw new Error('Usage: turnmesh gh-history <file.json> <owner/name>...')
    console.log(JSON.stringify(await saveGhHistory(file, { repos, ghBin: process.env.TURNMESH_GH || 'gh' }), null, 2))
  } catch (err) {
    const kept = file && existsSync(file) ? `; kept the previous ${file}` : ''
    console.error(`GitHub history not updated: ${err.code === 'ENOENT' && err.syscall?.startsWith('spawn') ? 'the gh command was not found' : (err.stderr || err.message).trim().split('\n')[0]}${kept}`)
    process.exitCode = 1
  }
} else if (cmd === 'analytics') {
  const load = (name, fallback) => optValue(name) ? orFail(() => readJson(optValue(name))) : fallback
  const history = load('--gh-cache', { prs: [], runs: [] })
  const ritualsDir = optValue('--rituals') || fileURLToPath(new URL('../rituals', import.meta.url))
  if (!statSync(ritualsDir, { throwIfNoEntry: false })?.isDirectory()) fail(`no such folder: ${ritualsDir}`)
  const { rituals, warnings } = loadRituals(ritualsDir)
  if (warnings.length) console.error(`Ignored ${warnings.length} invalid ritual record(s); run rituals validate for details`)
  const roadmap = orFail(() => readJson(optValue('--roadmap') || fileURLToPath(new URL('../roadmap.json', import.meta.url))))
  console.log(JSON.stringify(computeAnalytics({ roadmap, pointers: load('--pointers', {}), prs: history.prs, runs: history.runs, rituals }), null, 2))
} else if (cmd === 'staging') {
  const sub = process.argv[3] || 'validate'
  const file = process.argv[4]
  if (sub !== 'validate' || !file) {
    console.error('Usage: turnmesh staging validate <staging-env.json>')
    process.exitCode = 1
  } else {
    const doc = orFail(() => readJson(file))
    const envRes = validateStagingEnv(doc)
    const synRes = doc.syntheticUserPolicy ? validateSyntheticUserPolicy(doc.syntheticUserPolicy) : { ok: true, errors: [] }
    const out = { ok: envRes.ok && synRes.ok, errors: [...envRes.errors, ...synRes.errors] }
    console.log(JSON.stringify(out, null, 2))
    if (!out.ok) process.exitCode = 1
  }
} else if (cmd === 'meta') {
  const sub = process.argv[3] || 'create'
  const raw = process.argv[4]
  if (sub !== 'create' || !raw) {
    console.error("Usage: turnmesh meta create '<json>'")
    process.exitCode = 1
  } else {
    console.log(JSON.stringify(createMetaTask(orFail(() => parseJson(raw, '<json>'))), null, 2))
  }
} else if (cmd === 'archetypes') {
  console.log(JSON.stringify(listCatalog(), null, 2))
} else if (cmd === 'match') {
  const raw = process.argv[3]
  if (!raw) {
    console.error("Usage: turnmesh match '<task-json>'")
    process.exitCode = 1
  } else {
    console.log(JSON.stringify(matchTaskToAgents(orFail(() => parseJson(raw, '<task-json>'))), null, 2))
  }
} else if (cmd === 'slots') {
  const raw = process.argv[3]
  if (!raw) fail("Usage: turnmesh slots '{\"ready\":[...],\"active\":[...],\"harnesses\":{...}}'")
  console.log(JSON.stringify(planSlots(orFail(() => parseJson(raw, '<json>'))), null, 2))
} else if (cmd === 'utilization') {
  const log = process.argv[3]
  if (!log) fail('Usage: turnmesh utilization <events.jsonl> \'{"capacity":{"claude":2}}\' [--hours 24]')
  const hours = Number(optValue('--hours') ?? 24)
  if (!(hours > 0)) fail('--hours must be a positive number')
  const opts = process.argv[4]?.startsWith('{') ? orFail(() => parseJson(process.argv[4], '<json>')) : {}
  console.log(JSON.stringify(measureUtilization({ ...opts, events: orFail(() => readEvents(log)), windowMs: hours * 3600000 }), null, 2))
} else if (cmd === 'loop-health') {
  const log = process.argv[3]
  if (!log) fail('Usage: turnmesh loop-health <events.jsonl> \'{"mode":"balanced","ready":0,"active":0,"projects":[]}\'')
  const opts = process.argv[4] ? orFail(() => parseJson(process.argv[4], '<json>')) : {}
  const events = orFail(() => readEvents(log))
  console.log(JSON.stringify({ loops: orFail(() => loopHealth({ rituals: loadRituals(fileURLToPath(new URL('../rituals', import.meta.url))).rituals, ...opts, events })), errands: orFail(() => errandRotation({ mode: opts.mode, overrides: opts.overrides, projects: opts.projects, events })) }, null, 2))
} else if (cmd === 'loop-metrics') {
  const log = process.argv[3]
  if (!log) fail('Usage: turnmesh loop-metrics <events.jsonl> \'{"samples":[],"projects":[],"target":2}\' [--hours 24]')
  const hours = Number(optValue('--hours') ?? 24)
  if (!(hours > 0)) fail('--hours must be a positive number')
  const opts = process.argv[4]?.startsWith('{') ? orFail(() => parseJson(process.argv[4], '<json>')) : {}
  console.log(JSON.stringify(measureLoops({ ...opts, events: orFail(() => readEvents(log)), windowMs: hours * 3600000 }), null, 2))
} else if (cmd === 'dispatch-plan') {
  const raw = process.argv[3]
  if (!raw) {
    console.error("Usage: turnmesh dispatch-plan '<tasks-json-array-or-obj>' [--pointers <pointers.json>] [--reviews <external-review.json> [--log <events.jsonl>]]")
    process.exitCode = 1
  } else {
    const parsed = orFail(() => parseJson(raw, '<tasks-json-array-or-obj>'))
    const tasks = Array.isArray(parsed) ? parsed : (parsed.tasks || [])
    const opts = { ...(parsed.options || {}) }
    const reviewConfig = optValue('--reviews')
    if (reviewConfig && Object.hasOwn(opts, 'externalReviewers')) fail('Choose one outside roster: --reviews or options.externalReviewers.')
    const events = reviewConfig ? readEvents(optValue('--log') || 'events.jsonl') : []
    if (reviewConfig) {
      const config = orFail(() => loadReviewConfig(reviewConfig))
      opts.externalReviewers = reviewersNow({ config, events, hasKey: config.openrouter.enabled && Boolean(readKey()) }).map(r => {
        const entry = config[r.id]
        for (const key of ['roles', 'promoCredits', 'capacity']) if (Object.hasOwn(entry, key)) r[key] = entry[key]
        if (entry.available === false) r.available = false
        return r
      })
    }
    let active = []
    const pointersFile = optValue('--pointers')
    let warnings = []
    if (pointersFile) {
      if (Object.hasOwn(opts, 'initialLoad')) fail('Choose one load source: --pointers or options.initialLoad.')
      const derived = deriveDispatchState(orFail(() => readJson(pointersFile)), {
        fleet: opts.fleet, externalReviewers: opts.externalReviewers, includeActive: true
      })
      active = derived.active
      opts.initialLoad = derived.initialLoad
      opts.assignedIds = [...new Set([...(opts.assignedIds || []), ...derived.assignedIds])]
      warnings = derived.warnings
    }
    if (reviewConfig) countOutstanding(opts.initialLoad ??= {}, active, opts.externalReviewers, events, Date.now())
    const plan = planMultiHarnessDispatch(tasks, opts)
    console.log(JSON.stringify(warnings.length ? { ...plan, warnings } : plan, null, 2))
  }
} else if (cmd === 'loop-fsm') {
  const { source, fsms } = resolveOuterLoopFsms({ yamlPath: DEFAULT_OUTER_LOOPS_YAML, loadFn: loadOuterLoopFsms })
  const loopId = process.argv[3]
  if (!loopId) {
    console.log(JSON.stringify({ source, fsms }, null, 2))
  } else if (!Object.hasOwn(fsms, loopId)) {
    console.error(`Unknown loopId: ${loopId}`)
    process.exitCode = 1
  } else {
    const fsm = fsms[loopId]
    const validation = validateLoopFsm(fsm)
    const arg4 = process.argv[4]
    if (arg4 === '--envelope') {
      const nodeId = process.argv[5]
      const node = nodeId ? fsm.nodes.find((n) => n.id === nodeId) : null
      if (!node || node.kind !== 'agentic') {
        console.error(`Expected an agentic nodeId in "${loopId}". Valid agentic nodes: ${fsm.nodes.filter((n) => n.kind === 'agentic').map((n) => n.id).join(', ')}`)
        process.exitCode = 1
      } else {
        console.log(JSON.stringify(resolveNodeDispatchEnvelope(node), null, 2))
      }
    } else {
      const payload = arg4 ? orFail(() => parseJson(arg4, '<json>')) : null
      console.log(JSON.stringify(payload ? { ...stepLoopFsm(fsm, payload), source } : { ...fsm, source, validation }, null, 2))
    }
  }
} else if (cmd === 'self-reflect') {
  const args = process.argv.slice(3)
  const log = optValue('--log')
  if (log) args.splice(args.indexOf('--log'), 2)
  const payload = orFail(() => parseJson(args[0] || '{}', '<json>'))
  console.log(JSON.stringify(auditOuterLoops(log ? { ...payload, events: readLog(log) } : payload), null, 2))
} else if (cmd === 'story-plan') {
  const raw = process.argv[3]
  if (!raw) {
    console.error("Usage: turnmesh story-plan '<story-json>' ['<overrides-json>']")
    process.exitCode = 1
  } else {
    const story = orFail(() => parseJson(raw, '<story-json>'))
    const overrides = process.argv[4] ? orFail(() => parseJson(process.argv[4], '<overrides-json>')) : {}
    console.log(JSON.stringify(prescribeStoryPlan(story, overrides), null, 2))
  }
} else if (cmd === 'bug-intake') {
  const raw = process.argv[3]
  if (!raw) {
    console.error("Usage: turnmesh bug-intake '<bug-json-or-array>' [--roadmap <roadmap.json>]")
    process.exitCode = 1
  } else {
    const parsed = orFail(() => parseJson(raw, '<bug-json-or-array>'))
    const list = (Array.isArray(parsed) ? parsed : [parsed]).map((b) => createBugReport(b))
    const prioritized = prioritizeBugs(list)
    const rIdx = process.argv.indexOf('--roadmap')
    const rArg = rIdx !== -1 ? process.argv[rIdx + 1] : null
    if (rIdx !== -1 && (!rArg || rArg.startsWith('--'))) {
      console.error('Missing file path for --roadmap')
      process.exitCode = 1
    } else if (rArg) {
      const roadmap = orFail(() => readJson(rArg))
      const stories = (Array.isArray(prioritized) ? prioritized : prioritized.ordered || list).map((bug) => ({
        id: bug.id,
        title: bug.title,
        status: 'pronta',
        priority: bug.severity === 'sev0' || bug.severity === 'sev1' ? 'P0' : 'P1',
        effort: 'S',
        dependsOn: [],
        taskType: 'bug'
      }))
      console.log(JSON.stringify({ prioritized, roadmapStoriesCount: (roadmap.stories || []).length, suggestedStories: stories }, null, 2))
    } else {
      console.log(JSON.stringify(prioritized, null, 2))
    }
  }
} else if (cmd === 'admit' || cmd === 'scope-check') {
  try {
    if (!process.argv[3]) throw new Error("Usage: turnmesh admit '<contract>' ['{\"active\":[],\"limits\":{}}'] | turnmesh scope-check '<contract>' [changed-file...]")
    const contract = parseJson(process.argv[3], '<contract>')
    const res = cmd === 'admit'
      ? admitTask(contract, parseJson(process.argv[4] || '{}', '<json>'))
      : { outOfScope: outOfScope(contract, process.argv.slice(4)) }
    console.log(JSON.stringify(res, null, 2))
    if (cmd === 'admit' ? res.action !== 'admit' : res.outOfScope.length) process.exitCode = 1
  } catch (err) {
    console.error(err.message)
    process.exitCode = 2
  }
} else if (cmd === 'landing-check' || cmd === 'land-gate') {
  // landing-check compares size and scope only; land-gate also needs the review evidence.
  try {
    const args = process.argv.slice(3)
    const at = args.indexOf('--repo')
    const [, repo] = at < 0 ? [] : args.splice(at, 2)
    if (at >= 0 && (!repo || repo.startsWith('--'))) throw new Error('--repo needs the folder of the other repository')
    const [target, base = 'origin/main'] = args
    const inline = cmd === 'landing-check' && target?.trim().startsWith('{')
    if (!target) throw new Error(`Usage: turnmesh ${cmd} <story-id${cmd === 'landing-check' ? "|'<contract>'" : ''}> [base-ref] [--repo <dir>]`)
    const story = inline ? { contract: parseJson(target, '<contract>') } : readJson('roadmap.json').stories?.find((s) => s.id === target)
    if (!story) throw new Error(`no story ${target} in roadmap.json`)
    let res
    if (cmd === 'land-gate') res = gateStory(story, base, repo)
    else {
      if (!story.contract) throw new Error(`${target} has no contract in roadmap.json`)
      res = checkLanding(inline ? story.contract : { ...story.contract, taskId: target }, branchChanges(base, repo), repo ? { bookkeeping: [] } : {})
    }
    console.log(JSON.stringify(res, null, 2))
    if (!res.ok) process.exitCode = 1
  } catch (err) {
    console.error(err.message)
    process.exitCode = 2
  }
} else if (cmd === 'land-gate-pr') {
  try {
    const [title, base = 'origin/main'] = process.argv.slice(3)
    if (title === undefined) throw new Error("Usage: turnmesh land-gate-pr '<pull request title>' [base-ref]")
    const { stories } = readJson('roadmap.json')
    const ids = titleStories(title, stories.map((s) => s.id))
    if (!ids.length) console.log('Skipped: the title names no story, as in "fix: something (TM-12)".')
    else {
      const missing = ids.filter((id) => !stories.some((s) => s.id === id))
      if (missing.length) throw new Error(`not in roadmap.json: ${missing.join(', ')}`)
      const results = ids.map((id) => gateStory(stories.find((s) => s.id === id), base))
      console.log(JSON.stringify(results, null, 2))
      if (results.some((r) => !r.ok)) process.exitCode = 1
    }
  } catch (err) {
    console.error(err.message)
    process.exitCode = 2
  }
} else if (cmd === 'external-review') {
  try {
    console.log(JSON.stringify(await externalReviewCommand({ action: process.argv[3], repo: optValue('--repo'), pr: optValue('--pr'), configFile: optValue('--config') || 'external-review.json', log: optValue('--log') || 'events.jsonl' }), null, 2))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 2
  }
} else if (cmd === 'review-triage') {
  try {
    if (!process.argv[3]) throw new Error("Usage: turnmesh review-triage <reply.txt> ['{\"criteria\":[],\"results\":{}}']")
    const res = triageReview(parseReview(readText(process.argv[3])), parseJson(process.argv[4] || '{}', '<json>'))
    console.log(JSON.stringify(res, null, 2))
    if (res.verdict !== 'approve') process.exitCode = 1
  } catch (err) {
    console.error(err.message)
    process.exitCode = 2
  }
} else if (cmd === 'handoff-status') {
  const file = process.argv[3] || 'events.jsonl'
  if (!existsSync(file)) {
    console.error(`No event log at ${file}`)
    process.exitCode = 2
  } else {
    console.log(JSON.stringify(projectHandoff(logEvents(file, {}, 2)), null, 2))
  }
} else if (cmd === 'handoff-assess') {
  const raw = process.argv[3]
  if (!raw) fail("Usage: turnmesh handoff-assess '{\"reply\":{...},\"expected\":{...},\"since\":ms,\"now\":ms}' (add \"movedAt\" to judge the trial cycle instead)")
  const j = orFail(() => parseJson(raw, '<json>'))
  console.log(JSON.stringify(j.movedAt === undefined ? assessSession(j) : assessCycle(j), null, 2))
} else if (cmd === 'cascade-plan') {
  const file = process.argv[3] || fileURLToPath(new URL('../workflows/proactive-cascade.yaml', import.meta.url))
  const res = planProactiveCascade(orFail(() => readText(file)))
  console.log(JSON.stringify(res, null, 2))
  if (!res.ok) process.exitCode = 1
} else if (cmd === 'readme-check') {
  const file = process.argv[3] || 'README.md'
  const res = checkReadme(orFail(() => readText(file)))
  console.log(JSON.stringify(res, null, 2))
  if (!res.ok) process.exitCode = 1
} else if (cmd === 'retro-sync') {
  const args = process.argv.slice(3).filter((a) => a !== '--md')
  const file = args[0] || fileURLToPath(new URL('../roadmap.json', import.meta.url))
  const label = args[1] || 'Wave Digest'
  const digest = computeWaveDigest(orFail(() => readJson(file)), { label })
  if (process.argv.includes('--md')) process.stdout.write(digest.markdown + '\n')
  else console.log(JSON.stringify(digest, null, 2))
} else if (cmd === 'outcome') {
  const [storyId, json, file = 'roadmap.json'] = process.argv.slice(3)
  try {
    if (!storyId || !json) throw new Error("usage: turnmesh outcome <story-id> '<json>' [roadmap.json]")
    const next = recordOutcome(readJson(file), storyId, parseJson(json, '<json>'))
    const { ok, errors } = validateRoadmap(next)
    if (!ok) throw new Error(`roadmap is invalid: ${errors.join('; ')}`)
    writeJsonAtomic(file, next)
    console.log(JSON.stringify(next.stories.find((s) => s.id === storyId).execution.outcome, null, 2))
  } catch (err) {
    console.error(`Outcome not recorded: ${err.message}`)
    process.exitCode = 1
  }
} else if (cmd === 'refill') {
  try {
    const args = process.argv.slice(3)
    const at = args.indexOf('--dir')
    const dir = at < 0 ? fileURLToPath(new URL('../rituals', import.meta.url)) : args.splice(at, 2)[1]
    if (!dir || args.length > 1 || args[0]?.startsWith('--')) throw new Error('Usage: turnmesh refill [roadmap.json] [--dir rituals]')
    if (!existsSync(dir)) throw new Error(`no such folder: ${dir}`)
    const { stories } = readJson(args[0] ?? fileURLToPath(new URL('../roadmap.json', import.meta.url)))
    const { rituals, warnings } = loadRituals(dir)
    if (warnings.length) console.error(`Ignored ${warnings.length} invalid ritual record(s); run rituals validate for details`)
    const res = refillCandidates({ stories, rituals })
    if (!res.candidates.length) console.error('No recorded gap to suggest.')
    console.log(JSON.stringify(res, null, 2))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 2
  }
} else if (cmd === 'outcomes') {
  const args = process.argv.slice(3)
  const owed = args.includes('--owed')
  const file = args.find((a) => a !== '--owed') || fileURLToPath(new URL('../roadmap.json', import.meta.url))
  try {
    const unknown = args.find((a) => a.startsWith('--') && a !== '--owed')
    if (unknown) throw new Error(`unknown option ${unknown}`)
    const { stories } = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(stories)) throw new Error('stories must be an array')
    const outcomes = stories.map((s) => s?.execution?.outcome).filter((o) => o !== undefined)
    const invalid = outcomes.filter((o) => !validateOutcome(o).ok).length
    if (invalid) console.error(`Ignored ${invalid} invalid outcome(s); run roadmap validate for details`)
    console.log(JSON.stringify(owed ? owedReviews(stories) : summarizeOutcomes(outcomes), null, 2))
  } catch (err) {
    console.error(`Failed to read outcomes (${file}): ${oneLine(err.message)}`)
    process.exitCode = 2
  }
} else if (cmd === 'heartbeat') {
  const dir = process.argv[3]
  try {
    const busy = optValue('--busy')
    if (!dir || dir.startsWith('--') || (busy !== null && !(Number(busy) > 0))) throw new Error('Usage: turnmesh heartbeat <state-dir> [--busy <minutes>]; the lease token goes in TM_LEASE')
    console.log(JSON.stringify(heartbeat(dir, { busyMin: busy && Number(busy) })))
  } catch (err) {
    console.error(err.message)
    process.exitCode = err instanceof LeaseError ? 3 : 1
  }
} else if (cmd === 'handoff-watch') {
  const dir = process.argv[3]
  try {
    const limit = Number(optValue('--limit') ?? SILENCE_DEFAULTS.limitMs / 60000)
    if (!dir || dir.startsWith('--') || !(limit > 0)) throw new Error('Usage: turnmesh handoff-watch <state-dir> [--limit <minutes>]')
    if (!existsSync(dir)) throw new Error(`no such folder: ${dir}`)
    console.log(JSON.stringify(watchCoordinator(dir, limit * 60000), null, 2))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 2
  }
} else if (cmd === 'coordinate') {
  // Exit 3 means this session no longer coordinates and must stop.
  const args = process.argv.slice(3)
  const [dir, action, target, value, link] = args
  try {
    if (!dir || !action) throw new Error("Usage: turnmesh coordinate <state-dir> <status | claim <tool> | add '<json>' | start <id,id> <harness> [--operation-id <id>] | close <id,id> <evidence> | block <id> <reason> | wait <id> <label> [url] | ready <id,id> [harness]>; the lease token goes in TM_LEASE")
    const identified = args.slice(2).some(arg => /^--operation-id(?:=|$)/.test(arg))
    if (identified || (action === 'start' && args.length > 4)) {
      if (action !== 'start' || args.length !== 6 || link !== '--operation-id' ||
          [target, value, args[5]].some(arg => arg.startsWith('--'))) {
        throw new Error('expected start <ids> <harness> [--operation-id <id>]')
      }
    }
    // Using the lease token shows the holder is alive. A failed note must not fail the command.
    const alive = () => { try { if (process.env.TM_LEASE && currentLease(dir).token === process.env.TM_LEASE) heartbeat(dir) } catch { /* the command matters more */ } }
    if (action === 'status') { alive(); console.log(JSON.stringify(coordinatorStatus(dir), null, 2)) }
    else if (action === 'claim') {
      const claim = claimCoordinator(dir, target)
      // The claim counts as the first sign of life. A failed note must not lose the token.
      try { heartbeat(dir, { token: claim.token }) } catch { /* the token matters more */ }
      console.log(JSON.stringify(claim))
    } else {
      const change = action === 'add'
        ? { action, item: parseJson(target ?? 'null', '<json>') }
        : { action, ids: (target || '').split(',').filter(Boolean), harness: ['start', 'ready'].includes(action) ? value : null, note: value, link }
      if (identified) {
        change.operationId = args[5]
        change.ids = target.split(',')
      }
      const result = changeTasks(dir, change, { token: process.env.TM_LEASE || null })
      alive()
      const tasks = (identified ? result.tasks : result).map(t => ({ id: t.id, status: t.status, harness: t.harness ?? null }))
      console.log(JSON.stringify(identified ? { ...result, tasks } : tasks))
    }
  } catch (err) {
    console.error(err.message)
    process.exitCode = err instanceof LeaseError ? 3 : 1
  }
} else if (cmd === 'discovery-record') {
  const [dir, run, file] = process.argv.slice(3)
  try {
    if (!dir || !run) throw new Error("Usage: turnmesh discovery-record <state-dir> '<json>' [roadmap.json]; the lease token goes in TM_LEASE")
    const { stories } = readJson(file || fileURLToPath(new URL('../roadmap.json', import.meta.url)))
    console.log(JSON.stringify(recordDiscovery(dir, parseJson(run, '<json>'), { stories, token: process.env.TM_LEASE || null }), null, 2))
  } catch (err) {
    console.error(err.message)
    process.exitCode = err instanceof LeaseError ? 3 : 1
  }
} else if (cmd === 'panel') {
  const observer = orFail(() => observerOptions(process.argv.slice(3)))
  const sample = process.argv.includes('--sample')
  const port = Number(optValue('--port') ?? 8770)
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail('--port must be a number from 0 to 65535')
  const dir = sample ? mkdtempSync(join(tmpdir(), 'turnmesh-panel-')) : process.argv[3]
  if (!dir || dir.startsWith('--')) fail('Usage: turnmesh panel <state-dir> [--roadmap roadmap.json] [--rituals folder] [--port 8770], or: turnmesh panel --sample')
  if (sample) {
    writeSample(dir)
    process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0))
  }
  orFail(() => checkStateDir(dir))
  const server = orFail(() => createPanel({ dir, sample, observer, roadmapFile: optValue('--roadmap') || join(dir, 'roadmap.json'), ritualsDir: optValue('--rituals') || join(dir, 'rituals') }))
  server.on('error', (err) => fail(err.code === 'EADDRINUSE' ? `port ${port} is in use. Try: --port ${port + 1}` : err.message))
  server.listen(port, '127.0.0.1', () => console.log(`${sample ? 'Sample data. ' : ''}Panel at http://127.0.0.1:${server.address().port}/ (Ctrl+C stops it)`))
} else if (cmd === 'rituals') {
  try {
    runRituals(process.argv.slice(3))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
} else if (cmd === 'decide') {
  const args = process.argv.slice(3)
  const log = optValue('--log') ?? join(homedir(), '.turnmesh', 'decisions', 'events.jsonl')
  if (args.includes('--log')) args.splice(args.indexOf('--log'), 2)
  try {
    if (args.length !== 2) throw new Error(`Usage: turnmesh decide <question> '<json-object>' [--log events.jsonl]; the key goes in ${DECIDE_KEY}`)
    const [name, text] = args
    let input
    // The parser's own message would repeat the input.
    try { input = JSON.parse(text) } catch { throw new Error('The input must be a JSON object that is not empty') }
    console.log(JSON.stringify(await decide({ decisions: loadDecisions(DEFAULT_DECISIONS), name, input, log, key: process.env[DECIDE_KEY] }), null, 2))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
} else if (cmd === 'events') {
  console.log(JSON.stringify(readLog(process.argv[3]), null, 2))
} else {
  // Asking for help succeeds. A mistyped command must not pass for one that ran.
  if (cmd && !['help', '--help', '-h'].includes(cmd)) {
    console.error(`Unknown command: ${cmd}`)
    process.exitCode = 1
  }
  console.log('Usage: turnmesh <init [tasks.json] | onboard [--preview personal|build] [--tips start|dismiss|off] [--disabled <names>] [--have <names>] [--also <folder>] [--log <events.jsonl>] [--json] | run <tasks.json> [--yes] | panel <state-dir> [--sample] | external-review <status|openrouter|github> | decide <question> \'<json-object>\' [--log <events.jsonl>] | demo [--json] | soak | doctor [events.jsonl] [--json] | release-check [dir] | roadmap <validate|project|export-md> [file] | qa <validate|run|report> <file> [--emit-bug <out.json>] [--md] | gh-history <file.json> <owner/name>... | analytics [--gh-cache <file>] [--pointers <file>] [--rituals <dir>] | staging validate <file> | meta create \'<json>\' | archetypes | match \'<task-json>\' | dispatch-plan \'<json>\' [--pointers <file>] | slots \'<json>\' | utilization <events.jsonl> [\'<json>\'] [--hours <n>] | loop-health <events.jsonl> [\'<json>\'] | loop-metrics <events.jsonl> [\'<json>\'] [--hours <n>] | story-plan \'<story-json>\' [\'<overrides-json>\'] | bug-intake \'<bug-json-or-array>\' [--roadmap <file>] | review-triage <reply.txt> [\'<json>\'] | admit \'<contract>\' [\'<json>\'] | scope-check \'<contract>\' [file...] | landing-check <story-id|\'<contract>\'> [base-ref] | land-gate <story-id> [base-ref] [--repo <dir>] | land-gate-pr \'<title>\' [base-ref] | coordinate <state-dir> <status|claim|add|start|close|block|wait|ready> | discovery-record <state-dir> \'<json>\' [roadmap.json] | handoff-status [events.jsonl] | heartbeat <state-dir> [--busy <minutes>] | handoff-watch <state-dir> [--limit <minutes>] | handoff-assess \'<json>\' | cascade-plan [workflow.yaml] | readme-check [README.md] | retro-sync [roadmap.json] [label] [--md] | outcome <story-id> \'<json>\' [roadmap.json] | refill [roadmap.json] [--dir rituals] | outcomes [--owed] [roadmap.json] | rituals <list|show|validate|import-retros|new-retro|new-planning|due|open-actions|add> [--write] | loop-fsm [loopId] [--envelope <nodeId>|\'<json>\'] | self-reflect [\'<json>\'] [--log <events.jsonl>] | intake-assess \'<json>\' | intake-apply \'<json>\' | proactive-check \'<json>\' | next-wakeup \'<json>\' | loop-policy \'<json>\' | loop \'<json>\' | outer-loops \'<json>\' | run-eval <events.jsonl> | rca "<symptom>" [--archetype <name>] | topology | kb-add \'<json>\' | replay <events.jsonl> [--at <seq>] | events <events.jsonl>>')
}
