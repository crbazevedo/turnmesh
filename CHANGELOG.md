# Changelog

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
