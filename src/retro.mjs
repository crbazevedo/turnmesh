/**
 * Deterministic wave digest generator for `RETROS.md` & `planning_rituals` (`TM-117`).
 */

export function computeWaveDigest(roadmap, { label = 'Wave Digest', now = new Date().toISOString() } = {}) {
  const stories = Array.isArray(roadmap?.stories) ? roadmap.stories : []
  const active = stories.filter((s) => s && s.status !== 'arquivada')
  const done = active.filter((s) => s.status === 'concluida')
  const ready = active.filter((s) => s.status === 'pronta')
  const inProgress = active.filter((s) => s.status === 'em_curso')
  const blocked = active.filter((s) => s.status === 'bloqueada')
  const bugs = active.filter((s) => s.taskType === 'bug' || /^BUG-/i.test(String(s.id || '')))
  const openDeps = ready.filter((s) => Array.isArray(s.dependsOn) && s.dependsOn.some((dep) => {
    const target = stories.find((x) => x?.id === dep)
    return target && target.status !== 'concluida'
  }))

  const completionPct = active.length === 0 ? 0 : done.length === active.length ? 100 : Math.min(99, Math.round((done.length / active.length) * 100))
  const markdown = [
    `## ${label} (${now.slice(0, 10)})`,
    `- **Stories:** ${done.length}/${active.length} done (${completionPct}%) · ${ready.length} ready · ${inProgress.length} in progress · ${blocked.length} blocked`,
    `- **Bugs tracked:** ${bugs.length} (${bugs.filter((b) => b.status === 'concluida').length} closed)`,
    `- **Blocked-by-dependency ready items:** ${openDeps.length}${openDeps.length ? ` (${openDeps.map((s) => s.id).join(', ')})` : ''}`
  ].join('\n')

  return {
    at: now,
    total: active.length,
    done: done.length,
    ready: ready.length,
    inProgress: inProgress.length,
    blocked: blocked.length,
    completionPct,
    bugsTotal: bugs.length,
    bugsClosed: bugs.filter((b) => b.status === 'concluida').length,
    bottlenecks: openDeps.map((s) => s.id),
    markdown
  }
}
