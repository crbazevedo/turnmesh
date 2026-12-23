---
name: turnmesh-proactive
description: Horizon research agent triggered when the TurnMesh backlog is empty and triage is clean, proposing grounded next milestones via Intake.
---

# TurnMesh Proactive Horizon Skill

Prevents idle loops. When `shouldTriggerProactive(state, { pendingIntakeGates })` returns `{ trigger: true, reason: "idle_empty_backlog" }`, dispatch a decoupled research agent instead of sleeping on empty ticks.

## Procedure
1. Review the project's north stars, principles, completed milestones, `BACKLOG.md`, retro lessons, and recent failures in `kb/failure-modes.json`.
2. Identify 1–3 **pragmatic, realistic, high-leverage** next milestones or refinements.
3. Qualify each candidate through `turnmesh-intake` with:
   - `source: "proactive_agent"`
   - concrete `acceptanceCriteria`
   - honest effort sizing (`S | M | L`)
4. Route every proposal through `turnmesh-roadmap-replan` so the user gets an explicit priority gate before major scope or public actions execute.
5. Never silently spend restricted credits (`codex`) or publish publicly without authorization.
