---
name: turnmesh
description: Master TurnMesh dogfooding protocol. Enforce that every development task, research slice, review, release, and intake runs through TurnMesh tracking, triage, honest budgeting, CLI-first execution, and atomic state updates.
---

# TurnMesh Master Protocol (`/turnmesh`)

Every session that develops or operates TurnMesh-managed projects **must eat its own dogfood**. No invisible work.

**Check the role before the loop.** For a read-only inspection follow the [entry route](../../AGENTS.md#start-here). Read the target roadmap next and use the [program procedure](../turnmesh-program/SKILL.md). Return observations in the permitted channel. No live preflight, setup, tracking, takeover, worker dispatch or edits. Mark unavailable checks unknown. Stop here after the report.

If the project is available but its live state is not, follow [remote SDLC](../turnmesh-remote-sdlc/SKILL.md) for authorized proposals only. Never create a substitute lease or task folder. The loop below applies to authorized live operation.

For operational work keep the mandatory loop, authority and review gates. Use the same procedure on managed entry, resume, planning ticks and material changes. Resuming a question does not transfer coordination.

Before committing to a proposal or changing a shared rule, follow the [purpose review](../turnmesh-program/SKILL.md#purpose-review). Keep personal limits local. An approved change still needs all the normal gates.

On entry or return, apply the [bootstrap procedure](../../docs/specs/TMR-251.md) within the route above. Keep passive inspection separate from installing services and executing work.

## Mandatory Turn Loop
1. **Preflight (before acting):** run `turnmesh doctor`, inspect live triage, and check quota headroom honestly (`measured: true` vs. `measured: false`).
2. **Track every unit of work live:** before editing **any file** (code, docs, specs, skills, or roadmaps), mark it started with `turnmesh coordinate <state-dir> start <id> <tool>` (`add` it first if it is new), so it orbits the active harness in the live Mesh UI. Do not edit `pointers.json` by hand. The coordinator runs `add`, `start` and `close`; a dispatched worker does not (and is never given the lease token): it checks that its task is already active and reports evidence back. Only `close` it, with verifiable evidence, after tests pass. Never kill the always-on tick when empty — keep it running and trigger `turnmesh-proactive` instead.
3. **Layered orchestration (project workflow, see `workflow.example.yaml` → `skills + CLI` agentic leaves > MCP > CUA):** use declarative `workflow.yaml` FSMs (`workflows/outer-loops.yaml`) for fixed topologies, retries, gates, and state transitions, and `skills + CLI` inside `agentic` leaf nodes for semantic judgment and open-ended execution.
4. **Respect guardrails:** never dispatch disabled harnesses (`enabled: false`), never fabricate usage percentages, never push/publish without explicit human approval.
5. **SDLC delivery flow:** use **feature branch → PR → green CI → review → squash merge** for code changes. Do not push feature code directly to `main`. Record periodic retrospectives in `RETROS.md`.
6. **Hygiene gates before wrap-up:** run tests, `secret-scan.mjs` (`0 findings`), and `readiness.mjs`.
7. **Deterministic loop, semantic `self_reflection` & proactive horizon (NO passive heartbeats!):** run `turnmesh loop-policy '<json>'` on **every** tick and step the corresponding hybrid FSM (`src/loop-fsm.mjs`, `turnmesh loop-fsm`). Periodically invoke the 6th **`self_reflection`** outer-loop (`turnmesh self-reflect` + `buildSemanticReflectionPrompt()`) using eligible independent reviewers to compare user prompts, specs, docs, and transcripts against emitted outer-loop events — turning every semantic gap into a tracked bug/fix task. When backlog is empty, invoke `selectNextResearchProjects()` (`src/intake.mjs`).
8. **Self-unblock on technical doubts (`turnmesh-expert-unblock`):** never block by asking engineering questions to a non-technical user. Call `shouldEscalateToHuman()` (`src/expert.mjs`): only escalate irreversible external actions (`public_release`, `spend_money`, `auth_credentials`, `delete_user_data`, `legal_policy`). For everything else, dynamically compose a grounded prompt via `buildExpertPrompt()`, select an eligible specialist by capability and approved budget, record the Decision Record (`decision → options → rationale → rollback`), and keep moving.
9. **Proportional multi-project parallelism:** keep all active projects moving simultaneously via `allocateProjectSlots()` (anti-starvation floor of 1 slot/project), reserving more slots for higher-priority projects (`P1 > P2`).
10. **Decompose complex requests (`turnmesh-decompose`):** whenever a user request or research proposal spans multiple components or effort `L`, refine it into parallelizable `S`/`M` user stories across workstreams with explicit DAG dependencies via `applyDecompositionToRoadmap()` (`src/decompose.mjs`) and propagate into `roadmap.json` + derived `BACKLOG.md`. For the sub-tasks of one task, start the independent ones side by side with `planParts()` (see `turnmesh-decompose`).
11. **Cross-project meta-tasks (`meta_research`):** horizon research, vision evolution, and cross-repo audits stay *outside* individual project roadmaps, but MUST be registered in `pointers.json` via `createMetaTask()` (`scope: "cross-project"`, `project: "meta"`, `taskType: "meta_research"`) so they visibly orbit the active harness in the live Mesh UI with the `META` badge.
12. **Recheck delegation after compaction.** NEVER rely on prompt memory for eligibility or authority. Run `turnmesh dispatch-plan` on tasks and the current approved fleet. Match the role, available capacity and consent to this assignment. Never infer permission from a preset, a retrospective or a recovered quota. Name the author on reviews. Verify distinct sessions, provider requirements and publishing identities independently of the planner's harness labels. Hold ineligible reviews. Recheck any `fill_slots` plan and record `turnmesh coordinate <state-dir> start <id> <tool>` before authorized work starts. Explain idle capacity.
13. **Handoff:** transfer coordination cleanly across any enabled harness via `turnmesh-handoff`. When you start, resume or take over coordination, run the Takeover Checklist in `turnmesh-handoff`: schedule, watcher, `loop-health`, and report every `offline` or `overdue` loop.

## First setup with a new user
1. Run `turnmesh onboard`. Without a terminal prompt it lists what it found and the question.
2. Ask the user which of the listed things they have, then run `turnmesh onboard --have <names|none>`. Do not answer for them.
3. Add `--also <folder>` only for a folder the user allowed you to search, and `--log <state-dir>/events.jsonl` when a state folder exists.
4. Tell the user each item that is not `ran`, with its next step. Never ask for an API key in the chat: this command does not handle keys yet.
