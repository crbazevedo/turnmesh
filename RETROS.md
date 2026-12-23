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

## Retro 002 — 2026-12-23 (Cross-Harness Review Loop)
### What went well
- Parallelized **Claude adversarial review** alongside **Antigravity PR #2**, both visible live as `em_curso` in `pointers.json`.
- Claude caught **3 HIGH, 6 MEDIUM, 2 LOW** real bugs that unit tests had missed (`intake.mjs` dependency ordering & `split_chunk` effort drop, `sdlc.mjs` ignored `git` exit status, `loop-policy.mjs` invalid timestamps).
- All fixes landed cleanly in **PR #3** (`main @ 38eaa76`) with regression tests (**27/27 pass**, `CI/verify ✓ 4s`, `GitGuardian ✓ 1s`).

### Action items
- Keep running Claude re-review after every bug-fix PR (`tm-031-claude-re-review` in progress).
- Export `PANEL` properly before `node` in watchdog shell checks (caught when PR #3 tick printed `panel_down` falsely).
