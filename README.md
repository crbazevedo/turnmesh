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
npm test      # run zero-dependency test suite
npm run demo  # simulate outage, triage, adaptive chunking, routing & replay
```

## Layout

```text
turnmesh/
  src/
    atomic.mjs      # Temp-file + rename atomic JSON helpers
    events.mjs      # Append-only event store & deterministic projection
    budget.mjs      # Rolling 5h/7d windows, empirical cap & chunkPolicy
    chunker.mjs     # Adaptive effort-aware task splitter (L -> S/M chunks)
    triage.mjs      # 9-class failure diagnosis, RCA policies & backoff
    router.mjs      # Skill-aware Pareto harness selector
    scheduler.mjs   # Pure, zero-I/O fast control-plane tick
    adapters.mjs    # PATH-enriched CLI runner with timeouts
    cli.mjs         # CLI: demo | replay | events
  test/
    turnmesh.test.mjs
  docs/
    architecture.md
  workflow.example.yaml
```
