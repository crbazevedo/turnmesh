---
name: turnmesh
description: Master TurnMesh dogfooding protocol. Enforce that every development task, research slice, review, release, and intake runs through TurnMesh tracking, triage, honest budgeting, CLI-first execution, and atomic state updates.
---

# TurnMesh Master Protocol (`/turnmesh`)

Every session that develops or operates TurnMesh-managed projects **must eat its own dogfood**. No invisible work.

## Mandatory Turn Loop
1. **Preflight (before acting):** run `turnmesh doctor`, inspect live triage, and check quota headroom honestly (`measured: true` vs. `measured: false`).
2. **Track every unit of work:** record `em_curso` when starting and `concluida` with verifiable evidence when finished. Never leave silent failures or phantom completions.
3. **Prefer `skills + CLI > workflow.yaml > MCP > CUA`.**
4. **Respect guardrails:** never dispatch disabled harnesses (`enabled: false`), never fabricate usage percentages, never push/publish without explicit human approval.
5. **Hygiene gates before wrap-up:** run tests, `secret-scan.mjs` (`0 findings`), and `readiness.mjs`.
6. **Intake & proactive horizon:** route new initiatives through `turnmesh-intake` + `turnmesh-roadmap-replan`. When `shouldTriggerProactive()` fires on an empty backlog, invoke `turnmesh-proactive` to propose pragmatic next milestones.
7. **Handoff:** transfer coordination cleanly across any enabled harness via `turnmesh-handoff`.
