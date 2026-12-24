# TurnMesh Backlog (derived from roadmap.json)

## Control Plane & Outer Loops (81% · 86/106)
### Foundation: Control Plane, SDLC & Public Launch (v0.1–v0.4) — 100% (13/13) · target 2026-12-23
- **TM-001** `concluida` `P1` `code` `S` @antigravity — Guard pathToFileURL(process.argv\[1\]) in triage & budget _(migrated from BACKLOG.md)_
- **TM-002** `concluida` `P2` `ops` `S` @antigravity — Fix ReCoTurn package version and test script _(migrated from BACKLOG.md)_
- **TM-005** `concluida` `P1` `code` `S` @antigravity — Add check-slice.mjs verifier for slices 0.1.30–0.1.33 _(migrated from BACKLOG.md)_
- **TM-006** `concluida` `P2` `docs` `S` @antigravity — Consolidate README & CHANGELOG for ReCoTurn 0.1.48 _(migrated from BACKLOG.md)_
- **TM-009** `concluida` `P0` `ops` `M` @antigravity — Publish both public repos & HTTPS GitHub Pages _(migrated from BACKLOG.md)_
- **TM-010** `concluida` `P1` `docs` `S` @antigravity — Create AGENTS.md (CS146S W4 agent-ready repo) _(migrated from BACKLOG.md)_
- **TM-011** `concluida` `P1` `code` `S` @antigravity — Add readiness.mjs agent-readiness score (100/100) _(migrated from BACKLOG.md)_
- **TM-012** `concluida` `P0` `code` `S` @antigravity — Add secret-scan.mjs security scanner (0 findings) _(migrated from BACKLOG.md)_
- **TM-017** `concluida` `P0` `sdlc` `M` @antigravity — Add sdlc.mjs doctor and release-check module _(migrated from BACKLOG.md)_
- **TM-018** `concluida` `P1` `code` `S` @antigravity — Expose turnmesh doctor and release-check CLI commands _(migrated from BACKLOG.md)_
- **TM-020** `concluida` `P0` `code` `S` @antigravity — Add shouldTriggerProactive() & proactive horizon skill _(migrated from BACKLOG.md)_
- **PROP-01** `concluida` `P0` `ops` `S` @antigravity — Ship CHANGELOG.md and GitHub Releases v0.4.0 / v0.1.49 _(migrated from BACKLOG.md)_
- **PROP-03** `concluida` `P0` `sdlc` `S` @antigravity — Enable GitHub Actions CI in both repositories _(migrated from BACKLOG.md)_

### Feature Block 1: Deterministic Outer Loops — 80% (43/54) · target 2026-12-23
- **TM-007** `concluida` `P1` `code` `S` @antigravity — Reactive nextWakeup() planner _(commit 2da8902)_
- **TM-028** `concluida` `P0` `sdlc` `M` @antigravity [deps: TM-007] — Deterministic loop-policy & RETROS.md _(PR #1 merged)_
- **TM-035** `concluida` `P0` `code` `M` @antigravity [deps: TM-028] — 5-clock outer-loop topology & preset menu _(PR #7 & PR #8 merged)_
- **TM-038** `concluida` `P1` `code` `S` @antigravity [deps: TM-035] — recommendPreset() advisor _(PR #9 merged)_
- **TM-041** `concluida` `P1` `code` `M` @antigravity [deps: TM-038] — Persistent outer-loop driver with hysteresis _(PR #11 & PR #12 merged)_
- **TM-146** `concluida` `P2` `default` `M` [deps: TM-144, TM-142] — Suggest the next stories from recorded gaps when the queue is empty
- **TM-147** `bloqueada` `P1` `default` `S` [deps: TM-135] — Rehearse a real switch of coordinator between two harnesses
- **TM-148** `concluida` `P0` `default` `S` — Keep finished work when the runner cleans up a task folder
- **TM-149** `concluida` `P1` `default` `S` — Record unknown usage as unknown, not as zero
- **TM-150** `concluida` `P1` `default` `M` — Scheduler: respect new outages, cancelled dependencies and exhausted harnesses
- **TM-151** `concluida` `P2` `default` `S` — Accept long output from CLI harnesses
- **TM-152** `concluida` `P2` `default` `S` [deps: TM-148] — Give a task folder to ids git does not accept as branch names
- **TM-153** `concluida` `P1` `default` `S` [deps: TM-150] — Notice a retried task that hangs
- **TM-154** `concluida` `P2` `default` `S` [deps: TM-153] — Keep the runner ticking while a task never returns
- **TM-155** `concluida` `P2` `default` `S` — Audit the older loop and policy files for real bugs
- **TM-156** `concluida` `P1` `default` `S` [deps: TM-155] — Coordinator: refuse exhausted harnesses and report the real state
- **TM-157** `concluida` `P1` `default` `S` [deps: TM-155] — Triage: read failures by whole words and measure real silence
- **TM-158** `concluida` `P1` `default` `S` [deps: TM-155] — Loop driver: keep failed loops and damaged state visible
- **TM-159** `concluida` `P1` `default` `S` [deps: TM-155] — Loop state machine: waiting does not count as a visit
- **TM-160** `concluida` `P2` `default` `S` [deps: TM-155] — Count every active task, and only measured harnesses
- **TM-161** `concluida` `P2` `default` `S` [deps: TM-157] — Triage from what the run reported, not from words in its log
- **TM-162** `concluida` `P1` `default` `S` [deps: TM-155] — Audit the files that guard releases, secrets and routing
- **TM-163** `concluida` `P1` `default` `S` [deps: TM-162] — Guards never report success for something they did not check
- **TM-164** `concluida` `P1` `default` `S` [deps: TM-162] — Budget: an unreadable reset time keeps a harness unavailable
- **TM-165** `concluida` `P1` `default` `S` [deps: TM-162] — Never overwrite a damaged failure-mode catalog
- **TM-166** `concluida` `P2` `default` `S` [deps: TM-162] — Read workflow files as written, and ignore finished work in intake
- **TM-167** `concluida` `P1` `default` `S` [deps: TM-162] — Audit the last files never reviewed as a whole
- **TM-168** `concluida` `P1` `default` `S` [deps: TM-167] — Commands never report success for something they did not do
- **TM-169** `concluida` `P2` `default` `S` [deps: TM-167] — Correct counts and story types
- **TM-170** `concluida` `P1` `default` `S` [deps: TM-168] — Documented commands work as written
- **TM-171** `concluida` `P1` `default` `S` [deps: TM-170] — Decide what the quota guard does in TurnMesh, with tests
- **TM-172** `concluida` `P1` `default` `S` [deps: TM-171] — A retro is due only after new work
- **TM-173** `concluida` `P0` `bug` `M` [deps: TM-172] — An idle loop with an empty backlog is a failure
- **TM-176** `concluida` `P1` `bug` `S` [deps: TM-173] — Self-reflection reads the real event log and reports idle gaps _(self-reflect {} answers ok:true; the live log has gaps of 108, 59 and 51 minutes nobody reported)_
- **TM-177** `concluida` `P2` `bug` `S` [deps: TM-174] — A missing file or bad JSON gives one clear line, not a stack trace _(6 of 11 commands tried print a Node stack trace)_
- **TM-183** `concluida` `P0` `bug` `M` — Every usable harness slot gets work, and the loop measures how full they are _(On 2026-12-24 the live log shows 83 task starts for Claude, 4 for Grok and 0 for Antigravity, which was online: the loop never called the dispatch planner)_
- **TM-184** `concluida` `P0` `code` `M` — A catalog of routines the outer loops pick from in turn _(User request 2026-12-24: 23 routines to rotate through the outer loops, with different budgets)_
- **TM-185** `concluida` `P0` `code` `M` [deps: TM-183, TM-184] — Discovery names a routine, stays within its budget and reports how the time was spent _(User request 2026-12-24: priority work comes first; report outer vs inner share, backlog fill per project and always-on time)_
- **TM-206** `concluida` `P0` `code` `S` [deps: TM-185] — See which outer loops are healthy and which errands they pick _(User request 2026-12-24. Of 9 recorded discovery runs, 7 did not say which errand they did, so the rotation could not be judged)_
- **TM-208** `pronta` `P1` `research` `M` [parallel] [deps: TM-206] — Research: how a new outer loop is asked for, checked and turned on _(User idea 2026-12-24: a forge where the user, or the self-improvement loop, asks for a new outer loop. For research first; nothing is built until its result is accepted)_
- **TM-209** `pronta` `P2` `research` `M` [deps: TM-208] — Research: whether loops need types and nesting, and how the Mesh shows them _(User idea 2026-12-24: a forge where the user, or the self-improvement loop, asks for a new outer loop. For research first; nothing is built until its result is accepted)_
- **TM-210** `pronta` `P1` `research` `M` [parallel] [deps: TM-206] — Research: how to tell whether an outer loop is worth its cost _(User idea 2026-12-24: a forge where the user, or the self-improvement loop, asks for a new outer loop. For research first; nothing is built until its result is accepted)_
- **TM-211** `pronta` `P2` `research` `M` [deps: TM-208, TM-210] — Research: a skill that creates and connects outer loops, and how our library is kept _(User idea 2026-12-24: a forge where the user, or the self-improvement loop, asks for a new outer loop. For research first; nothing is built until its result is accepted)_
- **TM-207** `concluida` `P1` `code` `M` [deps: TM-206] — The panel comes with TurnMesh, with sample data to try it _(User request 2026-12-24: the panel existed on one computer only, with no version history)_
- **TM-212** `concluida` `P1` `code` `M` [deps: TM-207] — A free outside model or GitHub can review a pull request _(User request 2026-12-24: a free independent reviewer, and GitHub review as a first-class part of the mesh)_
- **TM-213** `concluida` `P1` `code` `M` [deps: TM-212] — The Mesh shows outside reviews while they run _(User request 2026-12-24: a free independent reviewer, and GitHub review as a first-class part of the mesh)_
- **TM-214** `pronta` `P1` `code` `M` [parallel] [deps: TM-212] — The loop asks an outside reviewer by itself when the main ones are out _(User request 2026-12-24: a free independent reviewer, and GitHub review as a first-class part of the mesh)_
- **TM-215** `concluida` `P1` `code` `M` [deps: TM-213] — The Loops view stays where you scroll, tells offline from overdue and works with any number of projects _(User request 2026-12-24)_
- **TM-216** `concluida` `P1` `code` `M` [deps: TM-213] — Every errand gets its turn, and a stopped scheduler shows as offline _(User request 2026-12-24)_
- **TM-217** `pronta` `P1` `code` `M` [parallel] [deps: TM-213] — The public repository carries only TurnMesh work and examples; the live roadmap of other projects lives outside it _(User request 2026-12-24)_
- **TM-218** `pronta` `P1` `code` `M` [deps: TM-214] — The coordinator runs independent sub-tasks side by side, across tools _(User request 2026-12-24)_
- **TM-219** `pronta` `P1` `research` `M` [parallel] — How each tool runs work in parallel: sub-agents, sessions, limits _(User request 2026-12-24)_
- **TM-220** `pronta` `P1` `code` `M` [parallel] [deps: TM-216] — Guided first setup: find the tools, ask what the user has, store keys safely and give tips in the first hours _(User request 2026-12-24)_
- **TM-221** `pronta` `P1` `code` `M` [parallel] [deps: TM-216] — Starting, resuming or handing over coordination turns the outer loops back on and checks them _(User request 2026-12-24)_

### TurnMesh v0.6.0: Non-Blocking Loops, Model Policy & Intake Sync — 100% (22/22) · target 2026-12-26
- **TM-050** `concluida` `P0` `code` `S` @antigravity [deps: TM-048] — Non-blocking await_gate in evaluateLoopPolicy() _(PR #20 merged (58719d0))_
- **TM-052** `concluida` `P0` `sdlc` `M` @claude [deps: TM-050] — Upgrade release-check & loop-driver for drift & em_curso continuity _(PR #21 (Claude spec + Antigravity impl))_
- **TM-055** `concluida` `P0` `research` `M` @gemini — Research model selection, thinking efforts & free credits across harnesses _(engine/artifacts/model-policy-audit.md)_
- **TM-056** `concluida` `P0` `code` `M` @antigravity [deps: TM-055] — Implement resolveModelPolicy(), freeCredits & promoPreservePenalty in budget/router _(PR #22)_
- **TM-057** `concluida` `P0` `code` `M` @antigravity [deps: TM-050] — Continuous event-driven work-stealing stepOnEvent() (default mode) _(PR #26)_
- **TM-067** `concluida` `P1` `code` `S` @antigravity [deps: TM-064] — Weighted proportional fair-share project allocator (P1/P1/P2 parallel) _(PR #34)_
- **BUG-001** `concluida` `P0` `bug` `S` @antigravity — Fix watchdog skipping loop-policy on empty backlog (#44) _(Issue #44 + PR #46)_
- **TM-085** `concluida` `P1` `default` `M` [deps: TM-084] — Compaction-safe deterministic dispatch-policy.mjs & CLI (reviewed by Claude + Grok)
- **TM-086** `concluida` `P1` `default` `S` [deps: TM-085] — Implement deriveDispatchState() (Claude L-spec) & README/CLI Usage sync
- **TM-087** `concluida` `P0` `default` `M` [deps: TM-086] — Hybrid deterministic+agentic outer-loop FSMs & self_reflection auditor (Claude + Grok)
- **TM-089** `concluida` `P0` `default` `M` [deps: TM-087] — Semantic self_reflection RCA prompt builder + live Claude/Grok RCA fixes
- **TM-090** `concluida` `P1` `default` `S` [deps: TM-089] — Weighted proportional project fairness 2:2:1 in dispatch-policy.mjs (Grok RCA fix)
- **TM-091** `concluida` `P1` `default` `M` [deps: TM-090] — Declarative workflows/outer-loops.yaml, zero-dep loader & Rule 3 layered SKILL.md
- **TM-093** `concluida` `P1` `default` `M` [deps: TM-091] — User Story Archetypes & Adjustable Treatment Playbooks (src/story-archetypes.mjs, reviewed by Claude + Grok)
- **TM-094** `concluida` `P1` `default` `S` [deps: TM-093] — \[Layered Refactor\] Dual-run parity: wire loadOuterLoopFsms() as default loader with fallback in loop-fsm.mjs
- **TM-096** `concluida` `P1` `default` `S` [deps: TM-094, TM-095] — \[Layered Refactor\] Minor release v0.7.0 & Retro 006 (prescribed by architecture_refactor playbook)
- **TM-101** `concluida` `P0` `default` `M` — Zero-dep proactive-cascade.yaml loader & dry-run DAG runner (turnmesh cascade-plan)
- **TM-105** `concluida` `P0` `default` `M` [deps: TM-101] — Low-watermark speculative cascade pre-refill in shouldTriggerProactive()
- **TM-112** `concluida` `P0` `default` `S` [deps: TM-105] — Wire lowWatermark pre-refill into evaluateLoopPolicy() & YAML-backed loop-fsm CLI _(turnmesh#80)_
- **TM-115** `concluida` `P0` `default` `S` [deps: TM-112] — Bind product_manager, product_owner & experts to all agentic outer-loop nodes _(turnmesh#79)_
- **TM-118** `concluida` `P0` `default` `S` [deps: TM-112] — Resolve loop-fsm agentic node archetype & experts into buildExpertPrompt() dispatch envelopes _(turnmesh#82)_
- **TM-119** `concluida` `P0` `default` `S` [deps: TM-118] — Wire resolveNodeDispatchEnvelope() into stepOuterLoopDriver() & harden CLI _(turnmesh#83)_

### TurnMesh runs your own tasks on your own project — 70% (7/10)
- **TM-174** `concluida` `P1` `code` `M` [deps: TM-173] — Run your own tasks: turnmesh run \<tasks.json\> _(A newcomer following the README on 2026-12-24 found no command that runs their own work; runCliAdapter also blocks, so nothing could run in parallel)_
- **TM-175** `concluida` `P1` `code` `S` [deps: TM-174] — turnmesh init finds the installed AI tools and writes a starter task file
- **TM-179** `concluida` `P1` `code` `M` [deps: TM-175] — turnmesh run checks each result: your test command and the files it may touch _(45% of 377 engineers name review capacity as the main bottleneck (vendor-sponsored LeadDev survey, 2026-11); run reports DONE whenever the tool exits 0)_
- **TM-180** `concluida` `P2` `code` `S` [deps: TM-179] — turnmesh run builds tasks from roadmap stories and their contracts _(On 2026-12-24 the land gate stopped TM-175 and TM-177 because hand-written prompts did not match the contracts)_
- **TM-181** `concluida` `P2` `code` `M` [deps: TM-179] — turnmesh run: a task can build on the work of another _(Comparable tools schedule dependent tasks in waves; run refuses dependsOn today)_
- **TM-182** `concluida` `P2` `bug` `S` — Stories of different projects do not block each other over the same file name _(2026-12-24: the live signals held TM-181 (TurnMesh) because RCT-20 (ReCoTurn) also may change README.md, in another repository)_
- **TM-186** `pronta` `P2` `code` `M` [parallel] — turnmesh run can hand tasks to Antigravity _(Antigravity built two stories and reviewed three today through its local agent API, but only through a private script; run supports command-line tools that wait for an answer)_
- **TM-187** `concluida` `P1` `code` `L` — The coordinator hands over by itself: it opens the new session, prepares it, checks it and only then steps down _(Carlos asked for it on 2026-12-24: today the handoff stops at asking him to paste a message. Antigravity's local command can open a session and message one already open, and its sessions can keep their own schedule. An improvised version runs in the live engine first. Size raised from 480 lines after two reviews added rollback fixes and tests)_
- **TM-188** `pronta` `P1` `code` `M` [parallel] [deps: TM-187] — A coordinator that goes silent is noticed and replaced _(Antigravity's quota cannot be read. If it runs out while coordinating, nothing hands over and every loop stops, as on 2026-12-23 at 23:08)_
- **TM-189** `pronta` `P2` `code` `M` [parallel] [deps: TM-187] — Each real handoff leaves a short recording of the panel _(Carlos asked on 2026-12-24 to film handoffs so these moments are not lost for marketing)_

### Fast model decisions where rules fall short, and rules wherever a decision has proved itself — 14% (1/7)
- **TM-198** `concluida` `P0` `docs` `M` — A framework for when to use a rule, a model decision, an agent or a person _(Asked by the owner on 2026-12-24. Prefer a research harness other than Claude when one has quota)_
- **TM-199** `pronta` `P0` `code` `M` [parallel] [deps: TM-198] — turnmesh decide asks one typed question and records the answer _(Asked by the owner on 2026-12-24. A local version already runs beside the engine in shadow mode)_
- **TM-200** `pronta` `P0` `code` `S` [deps: TM-199] — Trial: why a task failed, when no pattern matches _(Asked by the owner on 2026-12-24)_
- **TM-201** `pronta` `P1` `code` `S` [deps: TM-199] — Trial: does a review that cannot be parsed still block? _(Asked by the owner on 2026-12-24)_
- **TM-202** `pronta` `P1` `code` `S` [deps: TM-199] — Trial: when to hand coordination over _(Asked by the owner on 2026-12-24. The coordinator ran out 14 minutes after taking over on 2026-12-24)_
- **TM-203** `pronta` `P1` `code` `M` [deps: TM-200, TM-201, TM-202] — Proven decisions become rules _(Asked by the owner on 2026-12-24)_
- **TM-205** `pronta` `P2` `code` `S` [deps: TM-200, TM-201] — Trial: which story to start next, by comparing whole runs _(Asked by the owner on 2026-12-24)_

## Intake, Capabilities & SDLC (100% · 43/43)
### Feature Block 2: Intake, Capabilities & CI — 100% (43/43) · target 2026-12-24
- **TM-019** `concluida` `P0` `code` `M` @antigravity — Intake module with causal ETA propagation _(PR #3 hardened)_
- **TM-032** `concluida` `P0` `code` `M` @antigravity [deps: TM-019] — Explicit capabilities for gemini & muse _(PR #5 & PR #6 merged)_
- **TM-040** `concluida` `P0` `rca` `S` @claude [deps: TM-032] — Enforce enabled!==false end-to-end _(PR #10 merged)_
- **TM-044** `concluida` `P0` `code` `M` @antigravity [deps: TM-040] — First-class roadmap/backlog JSON model & CLI _(PR #13 merged (31ac802), 42/42 tests)_
- **TM-045** `concluida` `P1` `review` `S` @claude [deps: TM-044] — Adversarial review of roadmap.mjs _(5 HIGH, 6 MEDIUM, 5 LOW reported)_
- **TM-046** `concluida` `P0` `code` `M` @antigravity [deps: TM-045] — Harden roadmap.mjs, CLI exit codes & Retro 003 _(PR #15 merged (5cd9c4c), 45/45 tests)_
- **TM-047** `concluida` `P1` `sdlc` `S` @antigravity [deps: TM-046] — Enforce roadmap validate in GitHub Actions CI _(PR #16 merged (db8d979))_
- **TM-048** `concluida` `P1` `code` `S` @antigravity [deps: TM-047] — Migrate legacy BACKLOG.md history into roadmap.json & derive Markdown _(PR #17)_
- **TM-051** `concluida` `P0` `code` `M` @antigravity [deps: TM-048] — Close Intake -\> roadmap.json + derived BACKLOG.md loop _(PR #23)_
- **TM-058** `concluida` `P0` `code` `M` @antigravity [deps: TM-051] — First-class criticality attribute & push-back ack gate in intake/roadmap _(PR #26)_
- **TM-068** `concluida` `P1` `code` `S` @antigravity [deps: TM-067] — Add turnmesh-expert-unblock skill & src/expert.mjs self-unblock protocol _(PR #35)_
- **TM-074** `concluida` `P1` `code` `M` @antigravity [deps: TM-068, TM-070] — Add semantic epic-to-story decomposition engine & turnmesh-decompose skill _(PR #41)_
- **TM-076** `concluida` `P0` `feature` `S` @antigravity [deps: TM-074] — First-class task types registry (feature, bug, qa_usability, synthetic_eval...) _(PR #46)_
- **TM-077** `concluida` `P0` `feature` `M` @antigravity [deps: TM-076] — Bug intake & severity prioritization (createBugReport, prioritizeBugs) _(PR #46)_
- **TM-082** `concluida` `P1` `default` `M` — Agent Archetypes (9 roles) & Specialist Experts (7 domains) catalog (src/archetypes.mjs)
- **TM-083** `concluida` `P1` `default` `S` [deps: TM-082] — Task \<-\> Archetype/Skills/Experts Matchmaking engine & CLI (turnmesh match)
- **TM-084** `concluida` `P1` `default` `S` [deps: TM-083] — Attach deterministic archetypeMatch on task_dispatched (scheduler.mjs)
- **TM-102** `concluida` `P1` `default` `S` — CLI bug-intake & story-archetype prescription bridge into roadmap.json (turnmesh bug-intake)
- **TM-107** `concluida` `P1` `default` `S` [deps: TM-102] — Wire checkReadme() into checkReleaseReadiness() & turnmesh readme-check CLI
- **TM-108** `concluida` `P1` `default` `S` — BUG: createBugReport() should normalize S0..S3 aliases to sev0..sev3 (caught in live smoke test)
- **TM-114** `concluida` `P1` `default` `S` [deps: TM-108] — Add bug-intake --roadmap bridge & sync v0.8.0 CLI usage help _(turnmesh#80)_
- **TM-117** `concluida` `P1` `default` `S` [deps: TM-114] — Automate self-reflection wave digest (turnmesh retro-sync) feeding RETROS.md _(turnmesh#82)_
- **TM-121** `concluida` `P1` `default` `S` [deps: TM-119, TM-120] — Cover stepOuterLoopDriver envelopes & --md CLI output with tests _(turnmesh#85)_
- **TM-122** `concluida` `P1` `default` `S` [deps: TM-121] — Prepare v0.8.0 CHANGELOG, version bump & release-check (no tag or publish)
- **TM-123** `concluida` `P0` `default` `M` — First-class retros & plannings: ritual.v1 records, CLI & backfill
- **TM-128** `concluida` `P1` `default` `S` [deps: TM-123, TM-126, TM-127] — planning_rituals loop writes ritual records; document Rituals & Stats
- **TM-129** `concluida` `P1` `default` `S` [deps: TM-124] — Record raw (pre-review) vs corrected outcome per task
- **TM-130** `concluida` `P1` `default` `M` — Task contract with done-criteria, write scope & size-based admission
- **TM-131** `concluida` `P1` `default` `S` — Reviews must return runnable evidence before auto-fix
- **TM-132** `concluida` `P0` `default` `M` — Automated coordinator handoff before quota runs out
- **TM-133** `concluida` `P1` `default` `S` [deps: TM-128] — Load ritual records in turnmesh analytics
- **TM-134** `concluida` `P1` `default` `S` [deps: TM-129] — Record review outcomes for the last five reviewed tasks
- **TM-135** `concluida` `P1` `default` `M` [deps: TM-132] — Move the event log and coordinator lease check from the local engine into TurnMesh
- **TM-136** `concluida` `P1` `default` `M` [deps: TM-130, TM-131] — Use task contracts and review triage in the automatic loop
- **TM-137** `concluida` `P2` `default` `S` [deps: TM-124] — Fetch GitHub history from the CLI for analytics
- **TM-138** `concluida` `P1` `default` `S` [deps: TM-136] — Compare the real change with the task contract before landing
- **TM-139** `concluida` `P2` `default` `S` [deps: TM-134] — Record a review outcome from the CLI instead of editing the roadmap by hand
- **TM-140** `concluida` `P2` `default` `S` [deps: TM-135] — Recover the state lock when a crashed holder's pid was reused
- **TM-141** `concluida` `P1` `default` `S` [deps: TM-138, TM-139] — One merge check: contract respected, findings closed, fixes reviewed again
- **TM-142** `concluida` `P2` `default` `S` [deps: TM-139] — List the tasks still owed a review by another vendor
- **TM-143** `concluida` `P1` `default` `S` [deps: TM-141] — Run the merge check in CI for pull requests that name a story
- **TM-144** `concluida` `P2` `default` `S` [deps: TM-128] — List open retro actions that have no story
- **TM-145** `concluida` `P1` `default` `S` [deps: TM-143] — Run the merge check on work in another repository

## ReCoTurn SDK & Benchmarks (86% · 19/22)
### ReCoTurn v0.1.49: Topic, Store & Bench — 100% (15/15) · target 2026-12-23
- **RC-TOPIC** `concluida` `P0` `code` `S` @antigravity — Native optional topic support in Room _(99/99 tests pass)_
- **RC-BENCH** `concluida` `P1` `code` `S` @antigravity [deps: RC-TOPIC] — Zero-dep bench.mjs (10k replay in 2.32ms) _(commit 33aab7b)_
- **RC-EVAL** `concluida` `P2` `research` `M` @gemini [deps: RC-BENCH] — Research voice-turn evaluation dataset _(engine/artifacts/rc-eval-voice-dataset.md)_
- **TM-015** `concluida` `P0` `docs` `L` @antigravity — English ReCoTurn manifesto, 7 archetypes & 6 tutorials _(migrated from BACKLOG.md)_
- **PROP-02** `concluida` `P1` `code` `S` @antigravity — Ship ReCoTurn bench.mjs (1k/10k replay & fairness) _(migrated from BACKLOG.md)_
- **RCT-09** `concluida` `P1` `default` `S` — Zero-dep openOficinaRoom() auto-persisting JSONL wrapper with crash-tail recovery
- **RCT-11** `concluida` `P1` `default` `M` [deps: RCT-09] — Move core runtime {room,store,oficina-adapter}.{mjs,d.ts} into src/ & update exports/imports _(ReCoTurn#14)_
- **RCT-12** `concluida` `P1` `default` `S` [deps: RCT-11] — Sync ReCoTurn README/docs import paths after RCT-11 src/ move _(ReCoTurn#15)_
- **RCT-13** `concluida` `P1` `default` `S` [deps: RCT-11, RCT-12] — Tighten src/oficina-adapter.d.ts & wire tsc --noEmit into ReCoTurn CI _(ReCoTurn#16)_
- **RCT-14** `concluida` `P1` `default` `S` [deps: RCT-13] — Verify openOficinaRoom persistence & crash recovery in verify.mjs _(ReCoTurn#17)_
- **RCT-15** `concluida` `P1` `default` `S` [deps: RCT-14] — Refuse writes from a stale ReCoTurn session
- **RCT-16** `concluida` `P2` `default` `S` [deps: RCT-15] — Runnable example: a stale session is refused, reopens and continues
- **RCT-17** `concluida` `P1` `bug` `S` [deps: RCT-15] — Oficina adapter keeps log and turn usable after a failed write, a bad return or a stale request _(Three reproduced defects, 2026-12-24)_
- **RCT-21** `concluida` `P2` `bug` `S` — Type declarations describe what the code really does _(2026-12-24: impress returns no seq or type, urgency is optional in request, state has participants, activeTargets returns objects, and register, negotiateNext, yieldCurrent and resolveReturn of OficinaRoom are not declared)_
- **RCT-26** `concluida` `P1` `bug` `S` — A refused write inside subscribe is not swallowed _(Reproduced 2026-12-24: subscribe catches listener errors, so a refused append goes unnoticed)_

### ReCoTurn handles interruptions: people first, without yielding to every sound — 57% (4/7)
- **RCT-18** `concluida` `P1` `research` `S` — Spec: interrupt the current turn, people first _(https://arxiv.org/abs/2610.20172 ; spec approved 2026-12-24 (rct-18-interromper.md in the coordination vault, where ReCoTurn specs live))_
- **RCT-19** `concluida` `P1` `code` `M` [deps: RCT-18] — Implement interruption in the room, as the spec says
- **RCT-20** `concluida` `P2` `research` `M` [deps: RCT-19] — Benchmark: yield to real interruptions, not to every uh-huh _(https://arxiv.org/abs/2610.20172)_
- **RCT-22** `pronta` `P1` `code` `M` [deps: RCT-19, RCT-17, RCT-25] — An interrupted turn records what was actually heard, so the speaker can pick up from there _(OpenAI Realtime, Pipecat and LiveKit cut the agent's context to what was played; ReCoTurn records only that a turn was cut, so a returning agent repeats itself or assumes it was heard)_
- **RCT-23** `concluida` `P1` `code` `M` [deps: RCT-20] — A ready-made gate that ignores an uh-huh and lets a real interruption through _(A 2026 benchmark puts voice agents near chance at telling the two apart; our own benchmark has only a word list, right on 12 of 20 interruptions and wrong on 14 of 25 uh-huhs)_
- **RCT-24** `pronta` `P2` `code` `M` [deps: RCT-22] — Nobody waits forever: the queue can age requests and avoid the same speaker twice in a row _(The queue sorts strictly by urgency, so a low-urgency request can wait forever behind a steady stream of urgent ones)_
- **RCT-25** `pronta` `P1` `bug` `M` [parallel] — Giving someone the floor stays fast in a big room, as the README promises _(README audit, 2026-12-24, reproduced: 200 turns took 0.55 ms with 10 participants and 182 ms with 10,000, because each grant copies every participant and impression and sorts the whole queue)_

## Docs, Live UI & Observability (85% · 33/39)
### Live UI & GitHub Pages — 100% (30/30) · target 2026-12-24
- **UI-PAGES** `concluida` `P0` `docs` `M` @antigravity — English GitHub Pages for both repos _(HTTP 200 live)_
- **UI-FILTERS** `concluida` `P1` `code` `S` @antigravity [deps: UI-PAGES] — Comando ritual filters (RCA/Retro/Wrap-up) _(painel/index.html updated)_
- **UI-ROADMAP** `concluida` `P0` `code` `S` @antigravity [deps: TM-044] — Roadmap drawer showing real user stories & assignments _(painel/server.mjs + index.html live on :8770)_
- **TM-003** `concluida` `P0` `code` `S` @antigravity — Render real em_curso/despachada pointers orbiting in Mesh UI _(migrated from BACKLOG.md)_
- **TM-004** `concluida` `P1` `code` `S` @antigravity — Fix gateCounts(m) calculation in panel UI _(migrated from BACKLOG.md)_
- **TM-008** `concluida` `P0` `code` `S` @antigravity — Connect Comando view to real pointers.json events _(migrated from BACKLOG.md)_
- **TM-013** `concluida` `P1` `code` `S` @antigravity — Add clickable Next Cycle / Paused strip to Comando _(migrated from BACKLOG.md)_
- **TM-014** `concluida` `P1` `code` `M` @antigravity — Expand Roadmap swimlane with milestones & release ETAs _(migrated from BACKLOG.md)_
- **TM-016** `concluida` `P0` `docs` `L` @antigravity — English TurnMesh docs, comparisons & field report _(migrated from BACKLOG.md)_
- **TM-053** `concluida` `P1` `docs` `S` @gemini [deps: UI-PAGES] — Refresh GitHub Pages & CLI docs for v0.5.0 _(PR #25 (README CLI + v0.5/v0.6))_
- **TM-054** `concluida` `P1` `code` `M` @antigravity [deps: UI-ROADMAP] — Surface parallelizable ready-queue & outer-loops preset in panel _(painel/index.html readyStrip + synced semantics)_
- **TM-064** `concluida` `P0` `code` `M` @antigravity [deps: TM-054] — First-class projects\[\], per-project roadmap tabs, parallel research & Mesh color coding _(PR #32)_
- **TM-069** `concluida` `P1` `code` `S` @antigravity [deps: TM-064] — Fix Roadmap tab ReferenceError & instant renderRoadmapFast() _(painel/index.html syntax verified)_
- **TM-070** `concluida` `P1` `code` `M` @antigravity [deps: TM-069] — DAG execution wave timeline per workstream (conceptual / topological / dispatch parallelism) _(PR #37 + painel/index.html DAG view)_
- **TM-071** `concluida` `P1` `code` `S` @antigravity [deps: TM-070] — Add aguardando_externo state & sub-orbit satellite in Mesh UI _(PR #38 merged (4a16e9f))_
- **TM-072** `concluida` `P1` `code` `S` @antigravity [deps: TM-071] — Clickable external-monitor sub-orbit (Airflow/SageMaker/GH CI) with statusUrl & context _(PR #39 merged (c2a4a21))_
- **TM-073** `concluida` `P1` `code` `S` @antigravity [deps: TM-072] — Clickable story execution telemetry drawer (commit/PR links, prompt, tokens, artifacts) _(PR #40)_
- **TM-075** `concluida` `P1` `code` `S` @antigravity [deps: TM-073] — Add Roadmap search bar with auto-focus, scrollIntoView & highlight pulse _(PR #42)_
- **TM-080** `concluida` `P1` `default` `S` — Usage Mode Settings API & UI switcher (max_throughput, balanced, lean_conserve, research_only, release_freeze)
- **TM-081** `concluida` `P1` `default` `M` [deps: TM-080] — Analytics & Stats dashboard tab (KPIs, project/taskType/harness/archetype breakdowns, honest measured flags)
- **TM-095** `concluida` `P1` `default` `S` [deps: TM-094] — \[Layered Refactor\] Cutover & docs: update workflow.example.yaml & docs/index.html for layered control plane
- **TM-097** `concluida` `P0` `default` `M` [deps: TM-096] — Full README refactor & reusable README Standard (docs/readme-standard.md, Claude-prescribed)
- **TM-098** `concluida` `P0` `default` `M` [deps: TM-096] — Major GitHub Pages v0.7.0 update (§20-§23, Grok-audited, duplicate §17 fixed)
- **TM-104** `concluida` `P1` `default` `S` — Add Proactive Cascade & readme-check observability badges + v0.8.0 docs sync
- **TM-120** `concluida` `P1` `default` `S` [deps: TM-116, TM-117] — Add --md Markdown output to qa report & retro-sync + sync CLI usage help _(turnmesh#83)_
- **TM-124** `concluida` `P0` `default` `M` — Analytics module with sample sizes & GitHub history cache
- **TM-125** `concluida` `P0` `default` `S` [deps: TM-123, TM-124] — Panel APIs for rituals & analytics
- **TM-126** `concluida` `P0` `default` `M` [deps: TM-125] — Rituals tab: browse retros & plannings, planned vs actual
- **TM-127** `concluida` `P0` `default` `M` [deps: TM-125] — Stats overhaul: flow, quality, harness & forecast charts
- **TM-178** `concluida` `P2` `code` `S` [deps: TM-174] — The website shows the seven outer loops and how to run your own tasks

### A newcomer runs the demo and their own tasks in ten minutes, from the README alone — 0% (0/6)
- **TM-190** `pronta` `P0` `docs` `M` [parallel] — Every claim in the README, docs and site points to the code that backs it _(Mission given by the owner on 2026-12-24; author and reviewer must be different harnesses. The README's own dispatch-plan example fails in a clean clone)_
- **TM-191** `pronta` `P0` `code` `M` [parallel] [deps: TM-196] — doctor says what works on this machine, what is unknown, and what to do next _(Mission given by the owner on 2026-12-24; author and reviewer must be different harnesses. doctor reports Node missing while running on Node)_
- **TM-192** `pronta` `P0` `code` `M` [deps: TM-191, TM-194] — init and demo are useful on a machine with no AI tool set up _(Mission given by the owner on 2026-12-24; author and reviewer must be different harnesses. demo prints raw JSON, and init writes nothing when Claude is missing)_
- **TM-193** `pronta` `P0` `docs` `M` [deps: TM-190, TM-191, TM-192, TM-194, TM-195] — Quickstart in three tracks: demo, your own tasks, several harnesses _(Mission given by the owner on 2026-12-24; author and reviewer must be different harnesses)_
- **TM-194** `pronta` `P1` `docs` `S` [deps: TM-191] — Canonical memory in Markdown is a documented choice, with Obsidian, without it, or not at all _(Mission given by the owner on 2026-12-24; author and reviewer must be different harnesses)_
- **TM-195** `pronta` `P1` `docs` `S` [deps: TM-190] — One architecture diagram, in the usual terms _(Mission given by the owner on 2026-12-24; author and reviewer must be different harnesses)_

### The panel and the repository read well in US English — 100% (3/3)
- **TM-196** `concluida` `P0` `docs` `M` — All repository text is in US English _(Asked by the owner on 2026-12-24)_
- **TM-197** `concluida` `P0` `code` `L` — The local panel works in US English with live numbers and a one-page roadmap _(Asked by the owner on 2026-12-24. Settings listed no modes; Mesh read a file last edited on 2026-12-23; the timeline had 14 columns and over 6,000 pixels of rows)_
- **TM-204** `concluida` `P1` `docs` `S` [deps: TM-197] — A walkthrough video of real work _(Asked by the owner on 2026-12-24)_

## Oficina Viva Audio & SDK Integration (60% · 6/10)
### Audio Attribution Safety & ReCoTurn Integration — 60% (6/10) · target 2026-12-28
- **OV-01** `bloqueada` `P2` `rca` `M` @grok — Fix persistent audio attribution (turn nonce + seq dedup) _(ov-001-decision-record.md)_
- **OV-02** `concluida` `P2` `default` `S` — Check whether Oficina Viva reuses audio sessions by default
- **OV-03** `concluida` `P2` `default` `M` [deps: OV-02] — Optional: one audio session per utterance, off by default
- **OV-04** `concluida` `P1` `bug` `S` — The voices work on current macOS, and the spoken test never fails by chance _(2026-12-24, macOS 27.3, fresh clone: \`make check\` fails. \`say -v '?'\` lists "Luciana (Portuguese (Brazil))" but sidecar/voz.py looks for exactly "Luciana", so the Codex mode cannot speak. In live/desafio.py, 2 of 60 random prompts last over the 12 s limit, which stops the paid rehearsal at random)_
- **OV-05** `concluida` `P2` `ops` `S` — The offline tests run by themselves on every pull request _(The repository has no CI: the failures of OV-04 were found by hand)_
- **OV-06** `concluida` `P2` `feature` `M` — After a meeting, see who spoke how much, who interrupted, and whether the proposal changed afterwards _(Council 17 and 18 notes: Caio used 71% of the voice time, Bia did not speak, and nobody could say whether an interruption changed the decision. https://arxiv.org/pdf/2606.00820 warns that many changes of answer are not caused by the others)_
- **OV-07** `pronta` `P1` `bug` `S` [parallel] — A meeting too large to archive is still saved _(Reproduced on 2026-12-24 in the bug hunt)_
- **OV-08** `concluida` `P1` `bug` `S` — An interrupted audio upload is refused and can be sent again _(Reproduced on 2026-12-24 in the bug hunt)_
- **OV-09** `pronta` `P2` `bug` `S` [parallel] — An oversized provider reply does not end the room _(Reproduced on 2026-12-24 in the bug hunt)_
- **OV-10** `pronta` `P2` `bug` `S` [deps: OV-09] — A damaged or refused journal entry does not make the rest unrecoverable _(Reproduced on 2026-12-24 in the bug hunt)_

## QA, Usability & Playwright (100% · 9/9)
### QA & Usability Module (Playwright-first) — 100% (9/9) · target 2026-12-27
- **QA-01** `concluida` `P1` `research` `S` @gemini — Research Playwright-first usability QA workflow & evidence schema _(subagent aabe7e9d)_
- **QA-02** `concluida` `P1` `ops` `S` @antigravity — File GitHub issue for future multi-harness CUA support (#45) _(https://github.com/crbazevedo/turnmesh/issues/45)_
- **QA-03** `concluida` `P1` `feature` `M` @antigravity [deps: TM-076] — Add turnmesh-qa skill (Playwright scenarios, evidence, bug filing) _(PR #46)_
- **TM-078** `concluida` `P1` `default` `S` [deps: QA-01, STG-01] — Implement qa-scenario.v1 & stagingEnv/SYNTHETIC_QA validators
- **TM-079** `concluida` `P1` `default` `S` [deps: TM-078] — Wire qa validate, staging validate & meta create into src/cli.mjs
- **TM-103** `concluida` `P0` `default` `M` — Playwright-first CLI runner & failure-digest bug-report emitter (turnmesh qa run)
- **TM-106** `concluida` `P0` `default` `M` [deps: TM-102, TM-103] — Wire turnmesh qa run CLI bridging runQaScenario() -\> bug-intake -\> story-plan
- **TM-113** `concluida` `P0` `default` `M` [deps: TM-106] — Optional Playwright QA driver adapter & failure-to-bug emission in turnmesh qa run _(turnmesh#80)_
- **TM-116** `concluida` `P0` `default` `M` [deps: TM-113] — Add QA failure-digest & loop-health analytics summary (turnmesh qa report) _(turnmesh#82)_

## Staging & Synthetic Users (100% · 7/7)
### Staging Environments & Conversational Synthetic Users — 100% (7/7) · target 2026-12-28
- **STG-01** `concluida` `P1` `research` `M` @gemini — Research first-class staging environments & prod synthetic users _(subagent aabe7e9d)_
- **SYN-01** `concluida` `P1` `synthetic_eval` `M` @gemini — Research synthetic users for conversational journeys (ReCoTurn/Oficina) _(subagent aabe7e9d)_
- **RCT-03** `concluida` `P1` `default` `S` [deps: SYN-01] — Implement 4 SYN-01 synthetic voice personas in ReCoTurn & wire into CI
- **RCT-04** `concluida` `P1` `default` `S` [deps: RCT-03] — Wire omitted oficina-viva.test.mjs & topic.test.mjs into ReCoTurn CI (113/113)
- **RCT-05** `concluida` `P1` `default` `S` [deps: RCT-04] — Grok-reviewed selective case-insensitive withdrawal after replay in OficinaRoom (114/114)
- **RCT-07** `concluida` `P0` `default` `M` — OficinaRoom + loadOficinaRoom() crash-replay soak suite for all 4 SYN-01 personas
- **RCT-08** `concluida` `P1` `default` `S` — Complete ReCoTurn v0.2.0 staging contract: sync oficina-adapter.d.ts & CI typecheck
