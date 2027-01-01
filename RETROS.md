# Retrospectives

These historical notes preserve the original context. Retro 001 includes another project. Its figures belong to their named projects and dates. Use the [roadmap](roadmap.json) for current work and the [changelog](CHANGELOG.md) for releases.

## Retro 001 — 2026-12-23
### What went well
- Published both another project's repository (`v0.1.49`, 99 tests, benchmark `replay10k 2.32ms`) and `crbazevedo/turnmesh` (`v0.4.0`, 22 tests, `readiness 100/100`) with HTTPS GitHub Pages and green GitHub Actions CI.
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

## Retro 003 — 2026-12-23 (First-Class Roadmap & Live Mesh Visibility)
### What went well
- Replaced prose-only backlog status with first-class `roadmap.json` + `src/roadmap.mjs` + live `painel/server.mjs` API wiring (**PR #13**, **PR #14**) so clicking any milestone in **Roadmap** opens its real user stories, statuses, deps, and harness assignments.
- **Claude adversarial review (`TM-045`)** caught **5 HIGH, 6 MEDIUM, 5 LOW** defects in `src/roadmap.mjs` and `src/cli.mjs` before wiring `validate` into CI (including cycle validation, exit codes, `em_curso` wrongly marked `[parallel]`, and `arquivada` inflating percentages).

### What slipped
1. **Window of empty `em_curso` during final panel wiring** meant the user didn't see `tm-044` orbiting on the live Mesh between merge of PR #13 and dispatch of `TM-045`.
2. **`roadmap validate` wasn't enforcing non-zero exit codes** and `renderBacklogMarkdown` risked dropping handwritten items from `BACKLOG.md` if overwritten prematurely.

### Preventive actions (implemented now)
- Hardened `src/roadmap.mjs` and `src/cli.mjs` in **PR #15** (`TM-046`): cycle detection, strict schema/ref checks, exit code `1` on invalid docs/unknown subcommands, `fileURLToPath`, single `parallelizable` predicate (`status === 'pronta'`), `arquivada` excluded from denominator, 99% cap before `done === total`.
- Keep handwritten `BACKLOG.md` untouched until legacy stories (`TM-001`–`TM-006`) are migrated into `roadmap.json`.
- Always open the next `em_curso` pointer before closing or restarting the panel so the live Mesh accurately reflects active coordination work.

## Retro 004 — 2026-12-23 (`v0.6.0` Sprint: Non-Blocking Loops, Model Policy & Work-Stealing)
### What went well
- Shipped **PR #19–#26** cleanly with green CI (`53/53` tests, `roadmap validate` CI gate, `49/49` stories completed across all 4 workstreams).
- Parallelized **Claude** (`TM-052` spec in 22s), **Gemini/Research** (`TM-055` local model/effort/credits audit), and **Antigravity** (`PR #20`–`#26`) simultaneously with `em_curso` visibility.
- Fixed our own blind spot where `pendingGates > 0` stalled `loop-policy` and `shouldTriggerProactive()`; both are now strictly non-blocking.
- Delivered **`stepOnEvent()` continuous work-stealing** (default mode, no worst-case barrier wait) and first-class **`criticality` + push-back `ack` gate** (`TM-057`, `TM-058`).

### What slipped
1. **Stalled silently on `await_gate` for ~25 ticks** after `v0.5.0` before Carlos reinforced that pending approvals must never block the rest of the queue.
2. **Invalid `kind: 'spec'` slipped into `roadmap.json` in PR #20** before running `validate` — caught immediately by our own CI gate and fixed in the next commit.

### Preventive actions
- Always treat pending human gates as scoped per item (`taskIds`), never global loop blockers.
- Always inspect `validateRoadmap` output with non-zero exit before committing `roadmap.json`.
- Keep Grok CLI login status flagged (`model-policy-audit.md`) so promo 3rd-party credits (`gpt-6.3-astra`, Claude, Gemini) are actually dispatchable during outages.

## Retro 005 — 2026-12-24 (`v0.6.0` Release, Multi-Project Mesh, Grok `gpt-6.3-astra` & Self-Unblock)
### What went well
- Published **`TurnMesh v0.6.0`** (`PR #28`) and shipped **PRs #29–#42** with green CI (**65/65 tests**): `Promise.race` work-stealing + `buildModelArgs()`, first-class `projects[]` (`P1/P1/P2`), proportional `allocateProjectSlots()`, `turnmesh-expert-unblock`, `computeExecutionWaves()` DAG timeline, `aguardando_externo` sub-orbit satellite + clickable `externalDep` monitor drawer, `story.execution` telemetry drawer, `turnmesh-decompose` skill, and Roadmap search bar.
- Authenticated **Grok CLI (`2.0.25`)** and empirically proved `freeCredits`: `grok-4.7` hit weekly limit (resets in 4d), while **`grok --model gpt-6.3-astra`** ran live and delivered adversarial reviews (`tm-066`) and the `another project's Decision Record` Decision Record.
- Shipped **Another project's PRs #1–#4** (**98/98 tests**): an evaluation suite of 9 scenarios, root cleaned (`47 → 4 .mjs`), `.d.ts` + `tsconfig.json` + an extra export, and `a room's `fromEvents()`` token hydration.

### What slipped
1. **PR #29 merged before `gh pr checks` exit code was checked** (failed on `task_created` vs `task_added`); fixed in PR #30. Always chain `gh pr checks N && gh pr merge N`.
2. **`window.__setRmProject` called non-existent `renderRoadmap()`**, causing perceived tab latency until next SSE push; replaced with instant `window.__renderRoadmapFast()` (`TM-069`).
3. **Temporary duplicate `window.__openRoadmapNode` header** during patch editing; caught immediately by extracting `<script>` and running `node --check`.

### Preventive actions
- Always guard merges with `gh pr checks N && gh pr merge N --squash --delete-branch`.
- Always run `node --check` on extracted `<script>` after editing `painel/index.html`.
- Keep using `turnmesh-expert-unblock` and `turnmesh-decompose` so technical ambiguity never stalls the loop.


## Retro 006 (2026-12-24)
- **Window:** `v0.6.0` → **`v0.7.0`** (`PR #46`–`#65` in `TurnMesh`, `PR #5`–`#8` in another project; **91/91** + **114/114** tests green).
- **What went well:**
  - Parallel independent reviews by **Claude** and **Grok (`gpt-6.3-astra`)** caught real subtle defects on *every* PR (`collab-test`→`ab-test`, self-review on 3 `L` reviews, fail-open promo credits, unbounded FSM retry cycle, `pending` failing open, snake_case `taskType`, `2:2:1` project starvation, a room's case-insensitive replay withdrawal).
  - Cross-project **`META`** violet orbits kept horizon research & semantic RCA visible in the live Mesh without cluttering project roadmaps.
  - Dogfooded `turnmesh story-plan` on `EPIC-LAYERED` to derive and execute `TM-094` → `TM-095` → `TM-096` (`v0.7.0`).
  - Live panel `Usage Mode` (`Settings`) detected `max_throughput` change in real time and `loop-policy` caught a real panel outage (`restart_panel`, P1).
- **What hurt / bugs caught:**
  - **`BUG-001` (`Issue #44`):** Watchdog ticks drifted into passive `panel=200` heartbeats instead of calling `loop-policy` — fixed in `PR #46` + formalized in `self_reflection`.
  - Post-compaction delegation drift & brief silent edits (e.g. `TM-084`) — fixed structurally via `src/dispatch-policy.mjs`, `deriveDispatchState()`, and Rule 2/12 updates.
  - Naive slogan `skills + CLI > workflow.yaml` — replaced by layered architecture (`workflows/outer-loops.yaml` control plane → `skills + CLI` leaves).
  - `SEC-PATH` caught absolute home paths in `roadmap.json` before merge (`PR #47`); fixed to repo-relative paths.
- **Preventive actions:**
  - Keep running `self_reflection` semantic RCA periodically with expert agents (`claude` + `grok`).
  - Keep `codex` disabled until credits replenish, and enforce `PROMO_EFFORTS = {'S','M'}` + `allowPromoOverride` guard on Grok promo credits.
  - Always mark `em_curso` in `pointers.json` *before* editing **any** file and keep `gh pr checks N && gh pr merge N` mandatory.

## Retro 007 — 2026-12-24 (Coordinator outage and handoff)
30 PRs merged since retro-006

### What went well
- Both in-flight PRs (turnmesh PR 85, another project's PR 17) were merged green before the outage, so no code was lost.
- The written plan and the session transcript were enough for another harness to resume at the exact step.

### What slipped
- The live engine had no events.jsonl or snapshot.json, so the handoff procedure could not run as documented.
- Six stories were marked in progress at once although only one had started.
- Watchdog ticks passed triage and CI status as typed constants instead of measured values.
- The panel had the coordinator hardcoded and filed new TurnMesh tasks under another project.
- The outgoing coordinator could not be told to stand down: its watchdog kept firing after the outage.

### Preventive actions (implemented now)
- Keep an event log, snapshot and coordinator lease for the live engine.
- Derive loop-policy signals from live state.
- Show the lease holder and quota outages in the panel.

### Action items
- Mark a story in progress only when work on it starts.
- Move the lease and split-brain check from the local engine into TurnMesh.

## Retro 008 — 2026-12-24 (Reviews find real problems, but rarely see the fixes)
15 PRs merged since retro-007

### What went well
- 15 TurnMesh pull requests merged in 67 minutes, and all 34 CI runs in that time passed.
- Review found at least one real problem in each of the 9 tasks with a recorded outcome, 32 in total. 31 are fixed.
- The one story spec was refused before any code existed, which caught a gap that would have mixed two sessions in one log.

### What slipped
- Only 3 of those 9 tasks had their fixes reviewed again.
- Only 2 of the 9 reviews came from another vendor, because Grok ran out of its weekly quota.
- The automated handoff has only been rehearsed; no real switch has happened.
- Another project had no merges. one story is ready as another project's PR 18 and needs the user's approval.
- The command that drafts a retro could not read the file the new GitHub history command writes. Found and fixed while writing this one.

### Decisions
- Specs for another project are judged by a separate session against the written criteria, because the old review script only matches keywords.

### Preventive actions (implemented now)
- Move the lease and split-brain check into TurnMesh (retro-007 A5).
- Mark a story in progress only when work on it starts (retro-007 A4).

### Action items
- Block a merge until the landing check passes and fixes were reviewed again.
- List the tasks still owed a review by another vendor, and work through them when Grok is back.
- Rehearse a real switch of coordinator, not only one on a copy.

## Retro 009 — 2026-12-24 (Reviewing old code paid off more than adding new code)
12 PRs merged since retro-008

### What went well
- An audit of eight older core files found 8 real bugs, all reproduced before any were fixed. The worst deleted finished work.
- All 10 tasks where review found a problem had their fixes reviewed again, up from 3 of 9 in retro-008.
- All 39 CI runs in the period passed.

### What slipped
- v0.8.0 was called ready to publish before anyone had looked for bugs in the older code. That was wrong, and it was corrected.
- None of the 16 reviews came from another vendor, because Grok is out of quota until 27 December.
- TM-148 took seven review rounds. Its contract listed one way to lose work, and review kept finding others.
- No real switch of coordinator has happened, and another project's PR 18 and one more still wait for the user.

### Decisions
- Before a release is called ready, the core files it ships are reviewed, not only the changes.
- A standing rule is recorded once as a decision and is not carried as an open action.

### Preventive actions (implemented now)
- Block a merge until the landing check passes and fixes were reviewed again (retro-008 A3).
- List the tasks still owed a review by another vendor; the list exists, the reviews wait for Grok on 27 December (retro-008 A4).
- Make the merge rules automatic: CI and the merge check run before every merge, and the roadmap is validated in CI (retro-004 A2, retro-005 A1).
- Keep these as standing rules instead of open tasks: review again after a fix, scope approvals to one item, check the panel script after editing it, never let ambiguity stall the loop, mark work in progress before editing, keep codex disabled (retro-002 A1, retro-004 A1, retro-005 A2, retro-005 A3, retro-006 A2, retro-006 A3).
- Drop what no longer applies: the shell watchdog was replaced by the coordinator, Grok is logged in, and audits by a separate session replaced the periodic self-reflection (retro-002 A2, retro-004 A3, retro-006 A1).

### Action items
- Rehearse a real switch of coordinator once another harness has quota (retro-008 A5).
- Audit the older loop and policy files the same way.

## Retro 010 — 2026-12-24 (Ready means every shipped file was reviewed)
12 PRs merged since retro-009

### What went well
- Two more audits of older files found real bugs, each reproduced before it was fixed. The worst could erase the failure catalog or let a secret scan pass unread files.
- Every fix that review sent back was reviewed again, and all 24 CI runs in the period passed.
- No work was cut off when quota ran low: the coordinator paused with nothing open and resumed after the reset.

### What slipped
- v0.8.0 was called ready again with files still unreviewed, although retro-009 had decided against exactly that. The decision was not turned into a check.
- TM-157 took eleven review rounds to read failures from words in a log. Asking runs to report their reason (TM-161) was the better design and came last.
- The first real handoff waited for a person for two hours. The quota forecast behind it was pessimistic, and the waiting handoff blocked newer ones and hid the guard. The guard now reports while it waits and withdraws the handoff once quota is back.
- None of the reviews came from another vendor, because Grok is out of quota until 27 December.

### Decisions
- The release is not called ready until the list of files never reviewed is empty and their P1 bugs are fixed.
- Prefer a reported fact over a guess from text.

### Preventive actions (implemented now)
- Review the last files never reviewed as a whole before asking about the release.

### Action items
- Make commands fail when they did nothing, found by that review.
- Correct the wrong counts and story types it found.
- Rehearse a real switch of coordinator once another harness has quota (retro-009 A3).

## Retro 011 — 2026-12-24 (The code that runs the loop needs tests too)
3 PRs merged since retro-010

### What went well
- The release rule from retro-010 worked: a script now confirms that every source file was reviewed in full.
- Commands, planning counts and docs were checked against what they claim. Each confirmed problem was fixed, and a test now fails if a documented command does not exist.
- All nine CI runs in the period passed.

### What slipped
- The local scripts that run the loop had never been reviewed as a whole. The review found nine problems, among them a handoff that could have opened a harness that bills past its plan, and a quota guard that stopped after a handoff. The same decision, moved into TurnMesh, got one more finding in review.
- TM-169 took twelve review rounds and 25 findings, because it tried to guess story types from every form of a word. A narrow rule replaced it.
- The status panel showed invented progress figures again, after the same mistake had been fixed in another view.
- The queue ran empty. What is left waits for an approval or for another harness to have quota, and every review was still done by the same vendor.

### Decisions
- A decision that can spend money or move control lives in TurnMesh with tests; local scripts only carry it out.
- When a wording rule needs a third round of fixes, narrow the rule instead of widening it.
- When one view shows an invented number, check every view for the same number.

### Action items
- Move the quota guard's decisions into TurnMesh and test them.
- Rehearse a real switch of coordinator once another harness has quota (carried from retro-009).

## Retro 012 — 2026-12-24 (A reminder must not trigger itself)
2 PRs merged since retro-011

### What went well
- The quota guard's decisions moved into TurnMesh with tests, and the live guard uses them.
- The false retro reminder was questioned before it was obeyed, so the rule was fixed instead of producing another empty retro.

### What slipped
- The loop policy and the rituals command had two different rules for when a retro is due, and neither noticed that a retro's own pull request counted as new work.
- Most checks in the period found nothing to do: the remaining stories wait for an approval or for another harness to have quota.

### Decisions
- Each reminder has one rule, in one place, and is tested against the work it creates itself.

### Action items
- Rehearse a real switch of coordinator once another harness has quota (carried from retro-009).
