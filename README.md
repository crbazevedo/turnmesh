# TurnMesh

[![CI](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml/badge.svg)](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-106452)](https://crbazevedo.github.io/turnmesh/)

A CLI-first multi-harness AI agent orchestrator with replayable state and zero runtime dependencies.

## Why

Parallel coding, research, and review agents break quickly under context compaction, opaque quotas, and silent drift. TurnMesh keeps coordination explicit:

- **Replayable event log:** every decision appends to `events.jsonl` and deterministically reconstructs.
- **Layered control plane:** declarative `workflow.yaml` FSMs wrap `skills + CLI` agentic leaves so delegation survives context compaction.
- **An idle queue is a fault:** `loop-policy` names the next bug hunt, research or self-improvement run (and its next weighted `routine`) for a project, pausing discovery under budget only while other work is ready. A run counts only once recorded with the work it filed.
- **So is an idle harness:** given the live state of each harness, `loop-policy` fills every free slot at once and says why any other stays empty. `utilization` measures from the log how full they were.

## Demo

```bash
$ node src/cli.mjs cascade-plan
# Validates workflows/proactive-cascade.yaml (9 ordered stages, zero external deps).

$ node src/cli.mjs dispatch-plan '[{"id":"c1","kind":"code","effort":"M"},{"id":"r1","kind":"review","effort":"S","authorHarness":"antigravity"}]' --pointers pointers.json
# Spreads work fairly across enabled harnesses, protects promo credits, prefers reviewers other than the author.
```

## Quickstart

Requires **Node.js >= 20** and `git`.

```bash
git clone https://github.com/crbazevedo/turnmesh.git && cd turnmesh
node src/cli.mjs doctor
npm run demo
npm test
```

Run your own tasks, several at once. Put this in `tasks.json`:

```json
{ "tools": { "claude": {} }, "tasks": [{ "id": "docs", "prompt": "Document the public functions" }] }
```

Or let `node <turnmesh>/src/cli.mjs init` find your installed AI tools and write a starter `tasks.json`. Then, inside your project, `node <turnmesh>/src/cli.mjs run tasks.json` shows the plan and `--yes` starts it. Each task gets its own git worktree from your last commit, and the result says where its changes are. Claude Code's command is built in; other tools need `bin` and `args` with `{prompt}`. A tool runs on your account, with the permissions its command gives it.

A task may also name a `check`, such as `["npm", "test"]`, and the `files` it may change, such as `["src/", "README.md"]` (a final `/` means a whole folder). The check runs in the task's own folder once the tool ends well. A task that fails its check or changes other files is reported as failed, with its work kept; one without them is reported as not checked. Files git ignores are not looked at.

A task with `"dependsOn": ["docs"]` waits for the tasks it names and starts from their work, committed on their own `turnmesh/` branches and combined. It is not started if one of them fails or does not pass its check, or if their work does not merge cleanly; the result says which. Files git ignores, and files a check makes, are not passed on.

If your project keeps a `roadmap.json`, a task can be just `{ "story": "<id>" }`, plus an optional `check` and `notes`. Its prompt and `files` come from the story's contract in your last commit. A story that is done, incomplete, too large, or waiting on one that is neither done nor in the file, is refused with the reason, and nothing starts.

## Overall Architecture

```text
  ┌─────────────────────────────────────────────────────────────────────┐
  │  Declarative Control Plane  (workflows/*.yaml, zero-dep loader)     │
  │  edges · retries (maxVisits) · gates · fail-closed transitions      │
  └──────────────────────────────┬──────────────────────────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │  Dispatch & Matchmaking  (dispatch-policy · archetypes · story-plan)│
  │  project weights · promo guard · independent review · expert match  │
  └──────────────────────────────┬──────────────────────────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │  Agentic Leaves  (skills + CLI across enabled harnesses)            │
  └──────────────────────────────┬──────────────────────────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │  Append-Only Log  (events.jsonl · pointers.json · roadmap.json)     │
  │  ─► replay · QA/staging · Stats & Settings UI · self_reflection RCA │
  └─────────────────────────────────────────────────────────────────────┘
```

## The Seven Outer-Loops

```text
  [1] job_shop         10s   preflight -> derive -> plan -> orbits -> execute -> CI -> merge
  [2] proactive_horizon 15m* research -> assess -> intake -> decompose -> wave
  [3] planning_rituals  1h   due? -> retro / refinement -> validate roadmap & backlog
  [4] self_improve      4h   metrics -> propose upgrade -> PR + CI + human gate
  [5] reporting        30m   snapshot (stats/health) -> digest & human comms
  [6] self_reflection   5m   structural audit + semantic RCA (intent vs events) -> bug cards
  [7] bug_hunt          1h*  pick area -> hunt -> reproduce -> file stories
  * sooner when fewer than two tasks are ready
```

Full formalization and node-by-node diagrams: [crbazevedo.github.io/turnmesh](https://crbazevedo.github.io/turnmesh/#outer-loops).

## Harness Support

| Harness | Role | Telemetry |
|---|---|---|
| Antigravity | Code, UI, review, cross-project meta | `unmeasured` (no local quota API) |
| Claude CLI | Deep review, architecture specs, complex code | `measured` (`/usage` percentages) |
| Grok CLI | Code & independent review (promo-credit aware) | `measured` (`grok usage --json`) |
| Gemini | Research, evals (non-code/CLI) | `unmeasured` |
| Muse | Personal offload (email, calendar, comms) | `unmeasured` |
| Codex | Supported; opt-out via `enabled: false` | `unmeasured` |

## Status & Limits

- **Maturity:** active pre-1.0 (`package.json`). Pure Node.js ESM, zero external runtime dependencies.
- **Unattended:** preflight, triage, roadmap validation, CI checks, README standard gate, and self-reflection audits.
- **Human gates:** public releases, spending, credentials, user-data deletion, and legal/policy decisions.
- **Known limits:** only Claude and Grok report quota percentages, the rest stay `unmeasured`; live UI CUA testing is planned (Playwright-first is active).

## Rituals & Stats

- `turnmesh rituals due` says whether a retro or planning is due; `--write` records a due planning. Retros need judgement: draft with `rituals new-retro`, then `rituals add <file>`.
- `turnmesh analytics` reports flow, quality and forecasts with sample sizes, and `measured: false` when data is thin.
- `turnmesh handoff-status events.jsonl` shows the latest automated coordinator handoff. `turnmesh handoff-assess '<json>'` judges a new session's reply against the handoff checklist, or with `movedAt` its trial cycle; the self-driving handoff (`autoHandoffSteps`) moves the role only after one good cycle; `guardReturn` says when to hand it back if the new holder runs out of quota.
- `turnmesh loop-metrics events.jsonl` reports outer vs inner time share, backlog fill, and always-on run/stop stretches from the event log.

## Docs & Links

- **GitHub Pages (guides, architecture, outer-loops):** [crbazevedo.github.io/turnmesh](https://crbazevedo.github.io/turnmesh/)
- **README Standard (CI-enforced):** [`docs/readme-standard.md`](docs/readme-standard.md)
- **Changelog:** [`CHANGELOG.md`](CHANGELOG.md) · **Retrospectives:** [`RETROS.md`](RETROS.md) · **License:** MIT
