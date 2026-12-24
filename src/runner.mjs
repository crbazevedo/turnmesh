import { appendEvent, knownCount, projectState, readEvents } from './events.mjs'
import { writeJsonAtomic } from './atomic.mjs'
import { DEFAULT_SCHEDULER_MODE, planTick } from './scheduler.mjs'
import { POLICIES } from './triage.mjs'
import { combineWork, createWorktree, releaseWorktree } from './worktree.mjs'

const NO_ANSWER = Symbol('no answer')
const MAX_TIMER_MS = 2 ** 31 - 1 // Node fires longer timers at once

/** The promise's result, or NO_ANSWER after `ms`. */
async function within(promise, ms) {
  if (!(ms <= MAX_TIMER_MS)) return promise
  let timer
  try {
    return await Promise.race([promise, new Promise((done) => { timer = setTimeout(done, ms, NO_ANSWER) })])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Connects the pure control plane (planTick) to a real task executor (CLI or custom),
 * with optional git worktree isolation (work left in a task's folder or branch is
 * kept, and its closing event says where in `work`), retry/triage loop, and atomic snapshot export.
 *
 * Defaults to `continuous_work_stealing`: as soon as ANY in-flight task settles,
 * freed harnesses are immediately refilled without waiting for slower worst-case
 * tasks. A task with no answer after `config.staleActiveSec` (default 600) fails as
 * timed out and its folder is kept, since it may still be running. An answer after
 * that is only logged, as `task_late_result`. A good result may carry the `commit` that holds
 * its work: tasks that depend on it then start from there instead of `baseRef`. A failed result may carry `failureKind`
 * (see `FAILURE_KINDS` in triage.mjs), which decides what happens next instead of its text. Set `config.schedulerMode = 'batch_turn'` to restore barrier semantics.
 */
export async function runLoop({
  logPath,
  snapshotPath = null,
  config = {},
  budgetsProvider,
  executeTask,
  readTranscript = null,
  repoDir = null,
  worktreeBaseDir = null,
  baseRef = 'HEAD',
  maxTicks = 10
}) {
  let ticks = 0
  let totalDispatched = 0
  const useWorktree = Boolean(repoDir && worktreeBaseDir)
  const mode = config.schedulerMode || DEFAULT_SCHEDULER_MODE
  const staleSec = config.staleActiveSec ?? 600
  const inFlight = new Map() // taskId -> Promise<{ taskId }>
  const settledIds = new Set()
  const commits = new Map() // taskId -> the commit that holds its finished work

  const launchDispatch = (d, task) => {
    let wt = null
    // Cleans up before the closing event, so the log can say what was kept.
    let work
    const close = (event, { keep = Boolean(config.keepWorktrees) } = {}) => {
      if (wt?.ok && work === undefined) {
        work = { path: wt.path, branches: [wt.branch] }
        work = releaseWorktree(repoDir, wt, { keep })
      }
      appendEvent(logPath, { ...event, taskId: task.id, ...(work && { work }) })
    }
    const startedAt = Date.now()
    const measure = (res) => {
      const tokens = knownCount(res?.tokens)
      return { latencyMs: Date.now() - startedAt, usage: tokens === null ? { tokens, measured: false } : { tokens } }
    }
    const logLate = (res) => {
      const { latencyMs, usage } = measure(res)
      appendEvent(logPath, { type: 'task_late_result', taskId: task.id, harness: d.harness, ok: Boolean(res?.ok), latencyMs, ...usage, ...(work && { work }) })
    }
    const promise = (async () => {
      try {
        if (useWorktree && task.isolated !== false) {
          const from = (task.dependsOn || []).filter((id) => commits.has(id)).map((id) => ({ id, commit: commits.get(id) }))
          wt = createWorktree(repoDir, `${d.taskId}-a${task.attempts || 1}`, worktreeBaseDir, from[0]?.commit ?? baseRef)
          if (wt.ok && !wt.reused && from.length > 1) {
            wt = combineWork(repoDir, wt, from)
            if (!wt.ok) {
              appendEvent(logPath, { type: 'task_failed', taskId: task.id, reason: wt.error })
              // Trying again cannot help, and triage must not guess from the task names in the text.
              const { action, toStatus } = POLICIES.unknown
              appendEvent(logPath, { type: 'task_triaged', taskId: task.id, category: 'unknown', action, toStatus, nextRetryAt: null })
              return { taskId: d.taskId }
            }
          }
          if (!wt?.ok) {
            appendEvent(logPath, {
              type: 'task_failed',
              taskId: task.id,
              reason: `worktree_failed: ${wt?.error || 'unknown error'}`
            })
            return { taskId: d.taskId }
          }
        }
        const answer = Promise.resolve(executeTask(task, {
          harness: d.harness,
          modelPolicy: d.modelPolicy || null,
          cwd: wt?.ok ? wt.path : repoDir,
          ...(wt?.ok && { base: wt.base, branch: wt.branch })
        }))
        const res = await within(answer, staleSec * 1000)
        if (res === NO_ANSWER) {
          close({ type: 'task_failed', tokens: null, measured: false, reason: `timeout: no answer after ${staleSec} seconds` }, { keep: true })
          // Known to be a timeout, so triage must not guess from the task's text and start it again.
          const { action, toStatus } = POLICIES.timeout_unresponsive
          appendEvent(logPath, { type: 'task_triaged', taskId: task.id, category: 'timeout_unresponsive', action, toStatus, nextRetryAt: null })
          answer.catch((err) => ({ ok: false, error: err })).then(logLate).catch(() => {})
          return { taskId: d.taskId }
        }
        const { latencyMs, usage } = measure(res)
        if (res?.ok) {
          if (res.commit) commits.set(task.id, res.commit)
          close({
            type: 'task_completed',
            latencyMs,
            ...usage,
            evidence: res.evidence || (res.stdout ? String(res.stdout).slice(0, 180) : `exit 0 on ${d.harness}`)
          })
        } else {
          close({
            type: 'task_failed',
            ...usage,
            reason: res?.error || res?.stderr || `exit code ${res?.exitCode ?? 1}`,
            ...(res?.failureKind && { failureKind: res.failureKind })
          })
        }
      } catch (err) {
        close({
          type: 'task_failed',
          tokens: null,
          measured: false,
          reason: String(err?.message || err)
        })
      } finally {
        settledIds.add(d.taskId)
      }
      return { taskId: d.taskId }
    })()
    inFlight.set(d.taskId, promise)
  }

  while (ticks < maxTicks || inFlight.size > 0) {
    if (ticks < maxTicks) {
      ticks += 1
      const state = projectState(readEvents(logPath))
      const budgets = budgetsProvider ? budgetsProvider(state, Date.now()) : {}
      // The runner times its own tasks. A second clock here could call one stale just before it answers.
      const tasks = state.tasks.map((t) => inFlight.has(t.id) ? { ...t, dispatchedAt: new Date().toISOString() } : t)
      const plan = planTick({ ...state, tasks }, { ...config, schedulerMode: mode }, { now: Date.now(), budgets, readTranscript })

      for (const ev of plan.emitted) {
        appendEvent(logPath, ev)
      }

      const dispatches = plan.emitted.filter((e) => e.type === 'task_dispatched')
      totalDispatched += dispatches.length

      if (dispatches.length > 0 && executeTask) {
        const latestMap = new Map(projectState(readEvents(logPath)).tasks.map((t) => [t.id, t]))
        for (const d of dispatches) {
          const task = latestMap.get(d.taskId)
          if (task) launchDispatch(d, task)
        }
      }

      if (inFlight.size === 0) {
        const afterState = projectState(readEvents(logPath))
        if (snapshotPath) writeJsonAtomic(snapshotPath, afterState)
        const hasPending = afterState.tasks.some((t) =>
          t.status === 'pronta' || t.status === 'em_curso' || t.status === 'falhou'
        )
        if (!hasPending) break
        if (dispatches.length === 0 && plan.emitted.length === 0) break
        continue
      }
    }

    if (inFlight.size > 0) {
      if (mode === 'batch_turn' || ticks >= maxTicks) {
        await Promise.all([...inFlight.values()])
        inFlight.clear()
      } else {
        // Continuous work-stealing: wake up on ANY settlement and drain all already-settled entries
        const settled = await Promise.race([...inFlight.values()])
        inFlight.delete(settled.taskId)
        for (const id of settledIds) {
          inFlight.delete(id)
        }
        settledIds.clear()
      }
      const afterState = projectState(readEvents(logPath))
      if (snapshotPath) writeJsonAtomic(snapshotPath, afterState)
      if (ticks >= maxTicks && inFlight.size === 0) break
    }
  }

  return {
    ticks,
    totalDispatched,
    mode,
    finalState: projectState(readEvents(logPath))
  }
}
