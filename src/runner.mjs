import { appendEvent, projectState, readEvents } from './events.mjs'
import { writeJsonAtomic } from './atomic.mjs'
import { planTick } from './scheduler.mjs'
import { createWorktree, removeWorktree } from './worktree.mjs'

/**
 * Connects the pure control plane (planTick) to a real task executor (CLI or custom),
 * with optional git worktree isolation, retry/triage loop, and atomic snapshot export.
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

  while (ticks < maxTicks) {
    ticks += 1
    const state = projectState(readEvents(logPath))
    const budgets = budgetsProvider ? budgetsProvider(state, Date.now()) : {}
    const plan = planTick(state, config, { now: Date.now(), budgets, readTranscript })

    for (const ev of plan.emitted) {
      appendEvent(logPath, ev)
    }

    const dispatches = plan.emitted.filter((e) => e.type === 'task_dispatched')
    totalDispatched += dispatches.length

    if (dispatches.length > 0 && executeTask) {
      const latestMap = new Map(projectState(readEvents(logPath)).tasks.map((t) => [t.id, t]))
      await Promise.all(dispatches.map(async (d) => {
        const task = latestMap.get(d.taskId)
        if (!task) return
        let wt = null
        const startedAt = Date.now()
        try {
          if (useWorktree && task.isolated !== false) {
            wt = createWorktree(repoDir, `${d.taskId}-a${task.attempts || 1}`, worktreeBaseDir)
          }
          const res = await executeTask(task, { harness: d.harness, cwd: wt?.ok ? wt.path : repoDir })
          const latencyMs = Date.now() - startedAt
          if (res?.ok) {
            appendEvent(logPath, {
              type: 'task_completed',
              taskId: task.id,
              latencyMs,
              tokens: Number(res.tokens || 0),
              evidence: res.evidence || (res.stdout ? String(res.stdout).slice(0, 180) : `exit 0 on ${d.harness}`)
            })
          } else {
            appendEvent(logPath, {
              type: 'task_failed',
              taskId: task.id,
              reason: res?.error || res?.stderr || `exit code ${res?.exitCode ?? 1}`
            })
          }
        } catch (err) {
          appendEvent(logPath, {
            type: 'task_failed',
            taskId: task.id,
            reason: String(err?.message || err)
          })
        } finally {
          if (wt?.ok && wt.path && !config.keepWorktrees) {
            removeWorktree(repoDir, wt.path, { branch: wt.branch, deleteBranch: true })
          }
        }
      }))
    }

    const afterState = projectState(readEvents(logPath))
    if (snapshotPath) writeJsonAtomic(snapshotPath, afterState)

    const hasPending = afterState.tasks.some((t) =>
      t.status === 'pronta' || t.status === 'em_curso' || t.status === 'falhou'
    )
    if (!hasPending) break
    if (dispatches.length === 0 && plan.emitted.length === 0) break
  }

  return {
    ticks,
    totalDispatched,
    finalState: projectState(readEvents(logPath))
  }
}
