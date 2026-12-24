# Changelog

## v0.7.0 (2026-12-24)
- **Layered Orchestration Control Plane (`workflows/outer-loops.yaml`, `src/workflow-loader.mjs`, `src/loop-fsm.mjs`):** replaced the flat `skills + CLI > workflow.yaml` slogan with a layered architecture — declarative `workflow.yaml` control-plane FSMs wrapping `skills + CLI` agentic leaves across all 6 outer-loops (`job_shop`, `proactive_horizon`, `planning_rituals`, `self_improve`, `reporting`, and **`self_reflection`**). Fail-closed `stepLoopFsm()`, `maxVisits` cycle guards, and dual-run parity loader `resolveOuterLoopFsms()` (`TM-087`, `TM-091`, `TM-094`, `TM-095`, PR #56, #60, #63, #64).
- **Semantic Self-Reflection RCA (`src/loop-fsm.mjs`):** structural detectors (`passive_heartbeat_drift`, `silent_edit_no_orbit`, `single_harness_monopoly`, `stale_active_pointer`, `untracked_ci` vs `incomplete_rca`) plus `SEMANTIC_REFLECTION_SOURCES` and `buildSemanticReflectionPrompt()` — live-executed with **Claude** and **Grok (`gpt-6.3-astra`)** (`TM-089`, PR #58).
- **Compaction-Safe Multi-Harness Dispatcher (`src/dispatch-policy.mjs`):** deterministic resource- & complexity-aware `planMultiHarnessDispatch()`, `deriveDispatchState()` (`pointers.json` bridge), review-independence bonus (`+90`), hard `L/XL` promo-credit guard, `assignedIds` idempotency, and weighted proportional project fairness (`2:2:1`, `TM-085`, `TM-086`, `TM-090`, PR #54, #55, #59).
- **Agent Archetypes, Specialist Experts & Matchmaking (`src/archetypes.mjs`, `src/scheduler.mjs`):** 9 role archetypes + 9 specialist experts (`Event Sourcing`, `Event-Driven`, `DDD`, `Distributed Systems`, `QA/Playwright`, `Security`, `Observability/RCA`, `SRE/Performance`, `Data Governance/Privacy`), weighted token-bounded matchmaking (`catalogVersion: '1.1.0'`), and deterministic `archetypeMatch` persisted on `task_dispatched` (`TM-082`–`TM-084`, PR #51–#53).
- **User Story Archetypes & Adjustable Playbooks (`src/story-archetypes.mjs`):** 6 story archetypes (`architecture_refactor`, `breaking_change`, `bug_fix`, `new_feature`, `performance_or_sre`, `docs_or_research`), contract-aware SemVer recommendations, and `turnmesh story-plan` — dogfooded on `EPIC-LAYERED` (`TM-093`, PR #62).
- **QA, Staging, Synthetic Users, Bug Intake & Cross-Project `META` (`src/task-types.mjs`, `src/intake.mjs`, `src/qa.mjs`, `src/staging.mjs`):** first-class task types incl. `meta_research` (`scope: 'cross-project'`), `createBugReport`/`prioritizeBugs`, `qa-scenario.v1` + `computeFailureDigest()`, `stagingEnv` + `SYNTHETIC_QA` policy guardrails, `skills/turnmesh-qa/SKILL.md`, and live `Stats` & `Settings` UI tabs (`BUG-001` fixed, PR #46–#50).
- **91/91 tests passing**, `readiness 100/100`, `secret-scan 0 findings`.

## v0.6.0 (2026-12-23)
- **Continuous work-stealing default (`src/scheduler.mjs`):** added `stepOnEvent(state, event, config, env)` and `DEFAULT_SCHEDULER_MODE = 'continuous_work_stealing'` so fast harnesses are immediately refilled when tasks complete/fail without waiting for worst-case slow harnesses (`TM-057`, PR #26). Opt-in `batch_turn` preserved.
- **First-class `criticality` & push-back `ack` gate (`src/roadmap.mjs`, `src/intake.mjs`):** validated `criticality` (`critical|high|normal|low`) on milestones/stories; `assessRoadmapImpact()` computes `criticalImpacts`, `pushback`, `requiresAck`, and `pushbackReason`; `applyIntakeDecision(..., 'swap_priority')` pushes back unless explicit `ack: true` (`TM-058`, PR #26).
- **Non-blocking pending gates (`src/loop-policy.mjs`, `src/intake.mjs`, `src/loop-driver.mjs`):** pending human approvals never stall the rest of the queue or proactive horizon work (PR #20, #21, #23).
- **Resource-aware model & credit policy (`src/budget.mjs`, `src/router.mjs`):** added `HARNESS_MODEL_TIERS`, `resolveModelPolicy()`, non-fabricated `freeCredits`, and `promoPreservePenalty` (`-0.12`) reserving third-party promo credits for `L/review` or primary outages (`TM-055`, `TM-056`, PR #22).
- **SDLC drift, Intake→Roadmap & live UI (`src/sdlc.mjs`, `src/intake.mjs`, `README.md`):** `release-check` verifies `roadmap_valid` and `backlog_in_sync` (`exitCode = 1` on fail); `applyProposalToRoadmap()` closes the Intake→`roadmap.json` loop; `painel/` surfaces live `Fila paralelizável` and `outer-loops preset`; README refreshed and Retro 004 recorded (PR #21, #23, #24, #25, #27).
- **53/53 tests passing**, **49/49 roadmap stories (`100%`)**, `readiness 100/100`, `secret-scan 0 findings`.

## v0.5.0 (2026-12-23)
- **First-class Roadmap & Backlog (`src/roadmap.mjs`, `roadmap.json`):** structured workstreams, milestones, user stories, dependencies, assignments, parallelizable calculation, and derived `BACKLOG.md` export via `turnmesh roadmap <validate|project|export-md>` (PR #13, #14, #17, #18).
- **Adversarial hardening & CI gate (`TM-045`–`TM-047`):** cycle detection, strict schema/ref validation, non-zero exit codes, `pronta`-only `parallelizable` predicate, `arquivada` excluded from `%`, 99% rounding cap, Markdown escaping, `fileURLToPath`, and mandatory `roadmap validate` in GitHub Actions CI (PR #15, #16).
- **Outer-loop topology & advisor (`src/outer-loops.mjs`, `src/loop-driver.mjs`):** 5 independent clocks, 5 presets, `recommendPreset()` advisor, persistent `turnmesh loop` driver with hysteresis and error isolation (PR #7, #8, #9, #11, #12).
- **Deterministic fast loop & retros (`src/loop-policy.mjs`, `RETROS.md`):** pure priority-ordered `evaluateLoopPolicy()`, Retro 001–003 recorded (PR #1, #2, #4).
- **Explicit harness capabilities & `enabled !== false` enforcement (`src/router.mjs`):** non-code/CLI routing for `gemini`, personal offload/comms routing for `muse`, and strict end-to-end respect for disabled harnesses (PR #3, #5, #6, #10).
- **45/45 tests passing**, `40/40` roadmap stories completed, `readiness 100/100`, `secret-scan 0 findings`.

## v0.4.0 (2026-12-23)
- Added optional **Intake Module** (`src/intake.mjs`, `test/intake.test.mjs`) with causal ETA propagation, deadline risk detection, and priority gates (`TM-019`).
- Added **Proactive Horizon Trigger** (`shouldTriggerProactive()`) and reusable skills: `turnmesh-intake`, `turnmesh-roadmap-replan`, and `turnmesh-proactive` (`TM-020`).
- Added SDLC toolchain checks (`src/sdlc.mjs`, `test/sdlc.test.mjs`) and CLI commands `turnmesh doctor`, `turnmesh release-check`, and `turnmesh intake-assess` (`TM-017`, `TM-018`).
- Added pure reactive wakeup planner `nextWakeup()` in `src/scheduler.mjs` (`TM-007`).
- Published public repository and English GitHub Pages documentation with live UI screenshots, landscape comparison, field report, and narrated tutorials (`TM-009`, `TM-016`).
- Zero-dependency core with `100/100` agent-readiness score and clean `secret-scan`.
