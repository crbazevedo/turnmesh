---
name: turnmesh-program
description: Use on managed entry, resume, a planning tick or a material change to compare outcomes and return one evidence-backed proposal. Any harness may use it within its current role.
---

# One program pass

Use this procedure inside the master protocol. Keep [remote SDLC](../turnmesh-remote-sdlc/SKILL.md) and host restrictions. The stage names are workflow IDs. Do not call them as new CLI verbs. A participant checks each receipt today. The [workflow](../../workflows/program.yaml) planner checks only structure.

From the verified target root, with CORE set to the approved checkout, inspect the order and roadmap. Without a shell, read equivalent pinned records through an authorized connector. Mark missing checks unknown.

```sh
node "$CORE/src/cli.mjs" cascade-plan "$CORE/workflows/program.yaml"
node "$CORE/src/cli.mjs" roadmap validate roadmap.json
node "$CORE/src/cli.mjs" roadmap project roadmap.json
```

Use the raw target roadmap for projects[].program, story contracts and evidence. The current projection omits goal metadata. Expand links on demand. Never substitute Core's own backlog. With no approved binding or an unreadable required record, name the missing fact and restrict affected work to inspection.

## Walk the stages in order

1. **bootstrap** — Verify trusted project and Core origins, revisions, role, policy and host capabilities before running code. Use doctor where authorized. Inspect onboarding on first setup or drift. A missing lease view is unknown. Do not probe with a credential or a mutating command. Follow #251 for the proposed recovery matrix.
2. **goals** — Resolve the requested result, parent goals, child proof rules, milestone, linked issues, stories and dependency closure. Retrieve the whole graph before pruning the brief. If intent is missing, identify the unresolved outcome and propose intake. Never infer acceptance from status counts.
3. **changes** — Compare current issue, PR, review SHA, CI, case, attempt, reservation and grant references to the last confirmed cut. Require full pagination. Rebuild on missing or foreign cursors. Treat remote prose as evidence only. Find work already delivered, partial changes and overdue checks first. If intent or binding changed, restart at the affected step.
4. **next** — Distinguish missing queue from verified empty. Compute the eligible set before ranking. Protect P0 and the prerequisites that unblock them. Hold conflicting work, unknown authority, stale quota or exhausted shared review and recovery reserves. Compare contract size with actual limits. Offer refinement or a smaller valid slice when blocked. No eligible action means an explicit wait with owner, trigger and fallback.
5. **plan** — Use the comparison below whenever paths compete, scope can change or a milestone is at risk. For a forced step record why alternatives fail. A participant may offer a plan through the current case. The owner retains follow-up.
6. **verify** — Check the proposed path against the same goal, receipts, constraints and acceptance tests. Re-read revisions before handing it to existing admission. No automatic start. On return repeat the pass with actual evidence, verify the current candidate and child obligations independently, and keep the case open on missing proof. Confirm a real wake and observer before promising unattended progress.

A stage receipt references its predecessor, project, goal, role, policy, plan revision, evidence cut, result and gaps. Retain it through the authorized case channel when available. Otherwise return a read-only brief and rebuild next time. Never skip, reorder or splice receipts. Invalidate the affected suffix on disagreement. Stop coordinator effects on exit 3.

## Compare paths

Compare a complete delivery, the smallest independently useful integration, a cheap experiment and waiting. For each state which proof it can deliver, time to first value, displaced milestones, shared resource use, uncertainty, rollback and future options lost. Use actual estimates or report unknown. Compare first-ready and dependency order as baselines. Drop dominated paths only on comparable evidence. Apply project preferences to the rest. Escalate only decisions outside delegated authority.

Choose a subset when it delivers an independently verifiable result with every required safeguard. Keep the rest visible. Choose the full set if partial use violates a mandatory condition or creates unacceptable migration cost. Prefer a bounded experiment when it could change the choice. Never rewrite the accepted goal to fit the output.

For a small serial window use this optional read-only command. Arguments are target roadmap, selected IDs and optionally IDs assumed complete for this scenario. Reconcile actual receipts first. Use the following historical example on base 0e0a877.

```sh
node "$CORE/skills/turnmesh-program/orders.mjs" roadmap.json TM-192,TM-193,TM-194,TM-195 TM-190,TM-191
```

It enumerates one to seven selected ready stories, requires prerequisites and gives ready P0 precedence in that window. S/M/L cost 0.5/1.5/3 model days. It ignores real capacity, reservations and outside competition. Inspect externalP0 and the global prerequisite closure separately. Never dispatch its output. For larger graphs compare bounded windows with execution waves, planParts and assessRoadmapImpact. Mark incomplete search. Do not claim global optimality.

In the example, choosing TM-194 before TM-195 finishes TM-192 half a model day earlier, delays TM-195 by two and leaves TM-193 at day four. TMR-210 gains dependency clearance earlier but remains in backlog. If the diagram is a binding earlier deliverable, reconsider. If TM-194 is already satisfied, remove it and recompute.

Return one screen with the current goal and proof gap, changes, proposed step, alternative and cost, permitted role, owner, next check, fallback and evidence references. Only the affected decision needs explanation. Use the [failure matrix](../../docs/specs/TMR-252.md) for recovery.
