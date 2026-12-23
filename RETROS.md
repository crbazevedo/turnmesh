# Retrospectives

## Retro 001 — 2026-12-23
### What went well
- Published both `crbazevedo/ReCoTurn` (`v0.1.49`, 99 tests, benchmark `replay10k 2.32ms`) and `crbazevedo/turnmesh` (`v0.4.0`, 22 tests, `readiness 100/100`) with HTTPS GitHub Pages and green GitHub Actions CI.
- Built optional Intake Module with causal ETA replan (`src/intake.mjs`), proactive horizon trigger, SDLC `doctor`/`release-check`, and live `pointers.json` sync (403+ tracked items).

### What slipped
1. **Killed the empty watchdog tick** instead of keeping it alive to trigger proactive horizon work.
2. **Pushed commits directly to `main`** without feature branches, PRs, CI checks before merge, or explicit review notes.
3. **Ad-hoc loop decisions** instead of a single deterministic policy function in the repository.
4. **Delayed retro ritual** — improvements were discussed in chat rather than recorded in `RETROS.md`.

### Preventive actions (implemented now)
- Added pure, deterministic `evaluateLoopPolicy()` in `src/loop-policy.mjs` (`turnmesh loop-policy`) with strict priority order covering `restart_panel`, `fix_ci`, `run_triage`, `diagnose_stale`, `monitor_active`, `dispatch_ready`, `run_retro`, `await_gate`, and `trigger_proactive`.
- Enforced **branch → PR → green CI → review → squash merge** starting with this exact change (`TM-028`).
- Accelerated watchdog cadence to `*/1 * * * *` (fastest standard cron; paired with local 10s control-plane design).
- Added `RETROS.md` to track structured retrospectives and action items across cycles.
