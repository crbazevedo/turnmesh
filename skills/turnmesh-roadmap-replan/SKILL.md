---
name: turnmesh-roadmap-replan
description: Causal roadmap impact analysis, ETA delta propagation, and priority gates for incoming TurnMesh initiatives.
---

# TurnMesh Roadmap Replan Skill

Keeps roadmaps, dependencies, priorities, and ETAs causally consistent whenever a qualified initiative arrives from `turnmesh-intake`.

## Procedure
1. Run `assessRoadmapImpact(proposal, roadmap, { capacityPerDay, now })` from `src/intake.mjs`.
2. Present any **shifted milestones**, **deltaDays**, and **deadlineRisks** plainly to the user.
3. If `requiresGate` is `true`, pause at an explicit priority gate with four concrete options:
   - `accept_reestimate`: add at declared priority and accept updated ETAs.
   - `swap_priority`: promote to `P0` and acknowledge displaced lower-priority items.
   - `split_chunk`: downsize scope (`L/M → S`) to preserve existing deadlines.
   - `defer`: leave the roadmap unchanged. The full proposal is kept only in the returned event, so append it.
4. Call `applyIntakeDecision(proposal, roadmap, decision, { capacityPerDay })` with the capacity from step 1 and append the returned `intake.*` event to `events.jsonl` atomically. If `swap_priority` would delay a critical item, the call is refused until the user accepts that delay; then add `ack: true` to those options.
