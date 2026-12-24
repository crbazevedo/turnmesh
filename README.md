# TurnMesh

[![CI](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml/badge.svg)](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-106452)](https://crbazevedo.github.io/turnmesh/)

A CLI-first multi-harness AI agent orchestrator with replayable state and zero runtime dependencies.

## Why

Running multiple coding, research, and review agents in parallel breaks quickly under context compaction, quota limits, and silent failures. TurnMesh keeps coordination explicit:

- **Replayable event log:** every decision is appended to `events.jsonl` and deterministically reconstructed.
- **Compaction-safe dispatching:** declarative `workflow.yaml` outer-loops wrap `skills + CLI` agentic leaves so delegation survives context compaction.
- **Honest budgets & failure triage:** tracks rolling usage windows without fabricating unexposed quotas, and classifies failures with explicit recovery paths.

## Demo

```bash
$ node src/cli.mjs dispatch-plan '[{"id":"c1","kind":"code","effort":"M"},{"id":"r1","kind":"review","effort":"S","authorHarness":"antigravity"},{"id":"res1","kind":"research","effort":"S"}]'
# Spreads work across enabled harnesses, reserves promo credits for S/M, keeps reviews independent.
# Full interactive walkthrough: https://crbazevedo.github.io/turnmesh/
```

## Quickstart

Requires **Node.js >= 20** and `git`.

```bash
git clone https://github.com/crbazevedo/turnmesh.git && cd turnmesh
node src/cli.mjs doctor
npm run demo
npm test
```

## How It Works

```text
workflow.yaml (control plane: edges, retries, gates)
  └─ agentic leaves (skills + CLI, matched to archetypes & experts)
       └─ events.jsonl (append-only log) ─► replay / analytics / self-reflection
```

- **Outer-loop FSM:** 6 declarative loops (`job_shop`, `proactive_horizon`, `planning_rituals`, `self_improve`, `reporting`, `self_reflection`) in [`workflows/outer-loops.yaml`](workflows/outer-loops.yaml).
- **Dispatch policy:** resource- and complexity-aware planner with proportional project fairness and independent review routing ([`src/dispatch-policy.mjs`](src/dispatch-policy.mjs)).
- **Archetypes & matchmaking:** role archetypes, specialist experts, and adjustable story playbooks ([`src/archetypes.mjs`](src/archetypes.mjs), [`src/story-archetypes.mjs`](src/story-archetypes.mjs)).
- **Roadmap & intake:** structured milestones, dependencies, and bug intake in [`roadmap.json`](roadmap.json) with derived [`BACKLOG.md`](BACKLOG.md).
- **QA & staging:** zero-dependency validators for Playwright-first scenarios, staging environments, and safe synthetic users ([`src/qa.mjs`](src/qa.mjs), [`src/staging.mjs`](src/staging.mjs)).

## Harness Support

| Harness | Role | Telemetry |
|---|---|---|
| Antigravity | Code, UI, review, cross-project meta | `unmeasured` (no local quota API) |
| Claude CLI | Deep review, architecture specs, complex code | `measured` (when local logs exist) |
| Grok CLI | Code & independent review (promo-credit aware) | `unmeasured` (no local quota API) |
| Gemini | Research, docs, evals (non-code/CLI) | `unmeasured` |
| Muse | Personal offload (email, calendar, comms) | `unmeasured` |
| Codex | Supported; opt-out via `enabled: false` | `unmeasured` |

## Status & Limits

- **Maturity:** active pre-1.0 (`package.json`). Pure Node.js ESM, zero external runtime dependencies.
- **Unattended:** preflight checks, triage, roadmap validation, unit/CI verification, and self-reflection audits.
- **Human gates:** public releases, spending, credentials, user-data deletion, and legal/policy decisions.
- **Known limits:** vendor CLIs do not expose exact remaining quota percentages; live UI CUA testing is planned (Playwright-first is active).

## Docs & Links

- **GitHub Pages (guides, architecture, CLI reference):** [crbazevedo.github.io/turnmesh](https://crbazevedo.github.io/turnmesh/)
- **README Standard:** [`docs/readme-standard.md`](docs/readme-standard.md)
- **Changelog:** [`CHANGELOG.md`](CHANGELOG.md)
- **Retrospectives:** [`RETROS.md`](RETROS.md)
- **License:** MIT
