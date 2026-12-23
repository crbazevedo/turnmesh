# Changelog

## v0.4.0 (2026-12-23)
- Added optional **Intake Module** (`src/intake.mjs`, `test/intake.test.mjs`) with causal ETA propagation, deadline risk detection, and priority gates (`TM-019`).
- Added **Proactive Horizon Trigger** (`shouldTriggerProactive()`) and reusable skills: `turnmesh-intake`, `turnmesh-roadmap-replan`, and `turnmesh-proactive` (`TM-020`).
- Added SDLC toolchain checks (`src/sdlc.mjs`, `test/sdlc.test.mjs`) and CLI commands `turnmesh doctor`, `turnmesh release-check`, and `turnmesh intake-assess` (`TM-017`, `TM-018`).
- Added pure reactive wakeup planner `nextWakeup()` in `src/scheduler.mjs` (`TM-007`).
- Published public repository and English GitHub Pages documentation with live UI screenshots, landscape comparison, field report, and narrated tutorials (`TM-009`, `TM-016`).
- Zero-dependency core with `100/100` agent-readiness score and clean `secret-scan`.
