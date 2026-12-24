import { appendEvent, knownCount, projectState, readEvents } from './events.mjs'
import { writeJsonAtomic } from './atomic.mjs'
import { DEFAULT_SCHEDULER_MODE, planTick } from './scheduler.mjs'
import { createWorktree, releaseWorktree } from './worktree.mjs'

/**
 * Connects the pure control plane (planTick) to a real task executor (CLI or custom),
 * with optional git worktree isolation (work left in a task's folder or branch is
 * kept, and its closing event says where in `work`), retry/triage loop, and atomic snapshot export.
 *
 * Defaults to `continuous_work_stealing`: as soon as ANY in-flight task settles,
 * freed harnesses are immediately refilled without waiting for slower worst-case
 * tasks. Set `config.schedulerMode = 'batch_turn'` to restore barrier semantics.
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
  maxTicks = 10
}) {
  let ticks = 0
  let totalDispatched = 0
  const useWorktree = Boolean(repoDir && worktreeBaseDir)
  const mode = config.schedulerMode || DEFAULT_SCHEDULER_MODE
  const inFlight = new Map() // taskId -> Promise<{ taskId }>
  const settledIds = new Set()

  const launchDispatch = (d, task) => {
    let wt = null
    // Cleans up before the closing event, so the log can say what was kept.
    let work
    const close = (event) => {
      if (wt?.ok && work === undefined) {
        work = { path: wt.path, branches: [wt.branch] }
        work = releaseWorktree(repoDir, wt, { keep: Boolean(config.keepWorktrees) })
      }
      appendEvent(logPath, { ...event, taskId: task.id, ...(work && { work }) })
    }
    const startedAt = Date.now()
    const promise = (async () => {
      try {
        if (useWorktree && task.isolated !== false) {
          wt = createWorktree(repoDir, `${d.taskId}-a${task.attempts || 1}`, worktreeBaseDir)
          if (!wt?.ok) {
            appendEvent(logPath, {
              type: 'task_failed',
              taskId: task.id,
              reason: `worktree_failed: ${wt?.error || 'unknown error'}`
            })
            return { taskId: d.taskId }
          }
        }
        const res = await executeTask(task, {
          harness: d.harness,
          modelPolicy: d.modelPolicy || null,
          cwd: wt?.ok ? wt.path : repoDir
        })
        const latencyMs = Date.now() - startedAt
        const tokens = knownCount(res?.tokens)
        const usage = tokens === null ? { tokens, measured: false } : { tokens }
        if (res?.ok) {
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
            reason: res?.error || res?.stderr || `exit code ${res?.exitCode ?? 1}`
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
      const plan = planTick(state, { ...config, schedulerMode: mode }, { now: Date.now(), budgets, readTranscript })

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
