---
name: turnmesh
description: Master TurnMesh dogfooding protocol. Enforce that every development task, research slice, review, release, and intake runs through TurnMesh tracking, triage, honest budgeting, CLI-first execution, and atomic state updates.
---

# TurnMesh Master Protocol (`/turnmesh`)

Every session that develops or operates TurnMesh-managed projects **must eat its own dogfood**. No invisible work.

## Mandatory Turn Loop
1. **Preflight (before acting):** run `turnmesh doctor`, inspect live triage, and check quota headroom honestly (`measured: true` vs. `measured: false`).
2. **Track every unit of work live:** before editing **any file** (code, docs, specs, skills, or roadmaps), mark the task `status: "em_curso"` in `pointers.json` so it orbits the active harness in the live Mesh UI. Only transition to `concluida` with verifiable evidence after tests pass. Never kill the always-on tick when empty — keep it running and trigger `turnmesh-proactive` instead.
3. **Layered orchestration (`workflow.yaml` control plane → `skills + CLI` agentic leaves > MCP > CUA):** use declarative `workflow.yaml` FSMs (`workflows/outer-loops.yaml`) for fixed topologies, retries, gates, and state transitions, and `skills + CLI` inside `agentic` leaf nodes for semantic judgment and open-ended execution.
4. **Respect guardrails:** never dispatch disabled harnesses (`enabled: false`), never fabricate usage percentages, never push/publish without explicit human approval.
5. **SDLC delivery flow:** use **feature branch → PR → green CI → review → squash merge** for code changes. Do not push feature code directly to `main`. Record periodic retrospectives in `RETROS.md`.
6. **Hygiene gates before wrap-up:** run tests, `secret-scan.mjs` (`0 findings`), and `readiness.mjs`.
7. **Deterministic loop, semantic `self_reflection` & proactive horizon (NO passive heartbeats!):** run `turnmesh loop-policy '<json>'` on **every** tick and step the corresponding hybrid FSM (`src/loop-fsm.mjs`, `turnmesh loop-fsm`). Periodically invoke the 6th **`self_reflection`** outer-loop (`turnmesh self-reflect` + `buildSemanticReflectionPrompt()`) using expert RCA agents (`claude` + `grok`) to compare user prompts, specs, docs, and transcripts against emitted outer-loop events — turning every semantic gap into a tracked bug/fix task. When backlog is empty, invoke `selectNextResearchProjects()` (`src/intake.mjs`).
8. **Self-unblock on technical doubts (`turnmesh-expert-unblock`):** never block by asking engineering questions to a non-technical user. Call `shouldEscalateToHuman()` (`src/expert.mjs`): only escalate irreversible external actions (`public_release`, `spend_money`, `auth_credentials`, `delete_user_data`, `legal_policy`). For everything else, dynamically compose a grounded prompt via `buildExpertPrompt()`, dispatch a specialist Expert Agent (`claude`, `grok --model gpt-6.3-astra`, or `research`), record the Decision Record (`decision → options → rationale → rollback`), and keep moving.
9. **Proportional multi-project parallelism:** keep all active projects moving simultaneously via `allocateProjectSlots()` (anti-starvation floor of 1 slot/project), reserving more slots for higher-priority projects (`P1 > P2`).
10. **Decompose complex requests (`turnmesh-decompose`):** whenever a user request or research proposal spans multiple components or effort `L`, refine it into parallelizable `S`/`M` user stories across workstreams with explicit DAG dependencies via `applyDecompositionToRoadmap()` (`src/decompose.mjs`) and propagate into `roadmap.json` + derived `BACKLOG.md`.
11. **Cross-project meta-tasks (`meta_research`):** horizon research, vision evolution, and cross-repo audits stay *outside* individual project roadmaps, but MUST be registered in `pointers.json` via `createMetaTask()` (`scope: "cross-project"`, `project: "meta"`, `taskType: "meta_research"`) so they visibly orbit the active harness in the live Mesh UI with the `META` badge.
12. **Compaction-safe deterministic delegation (`dispatch-plan`):** NEVER rely on prompt memory to delegate across harnesses. Before coding or reviewing a batch, run `turnmesh dispatch-plan '<tasks-json>'` (`src/dispatch-policy.mjs`) to deterministically spread code/review/spec/research/personal tasks across `antigravity`, `claude`, `grok` (`gpt-6.3-astra`), `gemini`, and `muse` (never `codex`), keeping independent reviews off `authorHarness` and setting `em_curso` in `pointers.json` *before* starting.
13. **Handoff:** transfer coordination cleanly across any enabled harness via `turnmesh-handoff`.
