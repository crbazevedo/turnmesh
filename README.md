# TurnMesh

[![CI](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml/badge.svg)](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-106452)](https://crbazevedo.github.io/turnmesh/)

Lean, **CLI-first**, **event-sourced**, **resource-aware**, and **fault-tolerant** **multi-harness AI agent orchestrator**.

Zero external runtime dependencies. Pure Node.js ESM.

## What Makes TurnMesh Different

1. **Skills + CLI > Workflow YAML > MCP > CUA** — deterministic, inspectable, composable CLI orchestration with `PATH`-enriched adapters (`enrichedEnv`) that eliminate `exit code 127` failures.
2. **Event Sourcing & Time-Travel Replay** — append-only `events.jsonl` with deterministic state projection (`projectState(events)`) and replay at any sequence number (`turnmesh replay events.jsonl --at 5`).
3. **Honest Resource-Awareness** — rolling `5h` / `7d` usage windows, empirical `hit_limit` cap calibration, and explicit `measured: false` for harnesses without local telemetry (never fabricates percentages).
4. **Adaptive Effort-Aware Chunking** — when budgets tighten (`chunkPolicy: S`), oversized `L` tasks are automatically split into sequential, dependency-linked `S` chunks that fit inside available capacity.
5. **Skill-Aware Pareto Routing** — scores `(harness, kind)` from real empirical approval rate (Laplace-smoothed), capacity headroom, latency, `homeHarness` affinity, and remaining budget — replacing static failover lists.
6. **Systemic Failure Triage & Backoff** — classifies 9 failure classes (`reconciled_completed`, `superseded`, `rate_limit`, `auth_required`, `sandbox_blocked`, `command_not_found`, `timeout_unresponsive`, `process_crash`, `unknown`) with explicit recovery policies and exponential backoff.

## Quickstart

```bash
npm test                                    # run zero-dependency test suite (79 tests)
npm run demo                                # simulate outage, triage, adaptive chunking, routing & replay
node src/cli.mjs doctor                     # check node, git, gh, python3 & gh auth
node src/cli.mjs release-check .            # verify git cleanliness, roadmap_valid & backlog_in_sync
node src/cli.mjs roadmap validate           # validate first-class roadmap.json invariants (exit 1 on error)
node src/cli.mjs roadmap project            # compute workstream/milestone % & parallelizable queue
node src/cli.mjs roadmap export-md          # regenerate derived BACKLOG.md view
node src/cli.mjs qa validate scenario.json  # validate Playwright-first qa-scenario.v1 spec
node src/cli.mjs staging validate env.json  # validate stagingEnv & SYNTHETIC_QA guardrails
node src/cli.mjs meta create '<json>'       # create cross-project meta_research task for Mesh
node src/cli.mjs archetypes                 # list 9 role archetypes & 9 specialist experts
node src/cli.mjs match '<task-json>'        # deterministically match task -> archetype, experts, skills & tools
node src/cli.mjs dispatch-plan '<json>'     # compaction-safe multi-harness assignment planner
node src/cli.mjs outer-loops '{"advise":true}' # recommend preset from live budgets & backlog
```

## Capabilities & Model Policy (`v0.5.0`–`v0.6.0`)

- **Explicit Role Separation (`src/router.mjs`):** coding/CLI harnesses (`antigravity`, `claude`, `grok`, `codex` — `enabled: false` supported end-to-end) vs non-code/CLI research (`gemini`) vs personal offload & user comms (`muse`).
- **Resource-Aware Model Selection (`src/budget.mjs`):** `resolveModelPolicy(task, budget)` scales model tier & reasoning effort (`low`/`medium`/`high`) with quota pressure (`chunkPolicy`). Optional `freeCredits` keeps `measured: false` and applies `promoPreservePenalty` (`-0.12`) on `S/M` tasks so third-party promo credits (e.g., Grok Builder) are reserved for `L/review` or primary outages.
- **Non-Blocking Outer Loops (`src/loop-policy.mjs`, `src/loop-driver.mjs`, `src/intake.mjs`):** 5 independent clocks (`job_shop`, `proactive_horizon`, `planning_rituals`, `self_improve`, `reporting`), 5 presets, persistent driver with hysteresis & structured watchdog snapshot. Pending human gates never stall the rest of the queue or proactive work.

## Layout

```text
turnmesh/
  src/
    atomic.mjs       # Temp-file + rename atomic JSON helpers
    events.mjs       # Append-only event store & deterministic projection
    budget.mjs       # Rolling 5h/7d windows, empirical cap, chunkPolicy & resolveModelPolicy()
    chunker.mjs      # Adaptive effort-aware task splitter (L -> S/M chunks)
    triage.mjs       # 9-class failure diagnosis, RCA policies & backoff
    router.mjs       # Capability- & skill-aware Pareto harness selector + promo credit reserve
    scheduler.mjs    # Pure, zero-I/O fast control-plane tick & nextWakeup()
    loop-policy.mjs  # Deterministic priority-ordered always-on loop policy (non-blocking gates)
    outer-loops.mjs  # 5-clock topology, presets & recommendPreset() advisor
    loop-driver.mjs  # Persistent outer-loop driver with hysteresis & watchdog snapshot
    roadmap.mjs      # First-class roadmap.json validator, projector & BACKLOG.md exporter
    intake.mjs       # Causal ETA impact, applyProposalToRoadmap() & proactive trigger
    sdlc.mjs         # doctor & release-check (including roadmap_valid & backlog_in_sync)
    adapters.mjs     # PATH-enriched CLI runner with timeouts
    task-types.mjs   # First-class task types (incl. meta_research cross-project)
    qa.mjs           # Playwright-first qa-scenario.v1 validator & failure digest
    staging.mjs      # stagingEnv & safe SYNTHETIC_QA policy validators
    archetypes.mjs   # 9 role archetypes, 9 specialist experts & matchmaking engine
    dispatch-policy.mjs # Compaction-safe multi-harness dispatcher & deriveDispatchState()
    cli.mjs          # Full CLI surface
  roadmap.json       # Source of truth for workstreams, milestones, stories & dependencies
  BACKLOG.md         # Derived read-only Markdown view generated by `roadmap export-md`
  RETROS.md          # Structured retrospectives & preventive actions
  test/              # 79 zero-dependency unit & integration tests
  docs/              # English GitHub Pages docs & tutorials
  workflow.example.yaml
```
