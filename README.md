# TurnMesh

Lean, **CLI-first**, resource-aware, and fault-tolerant **multi-harness AI agent orchestrator**.

TurnMesh coordinates multiple heterogeneous AI coding harnesses (Claude Code, Antigravity, Grok, Gemini, Codex, or custom CLIs) through a single declarative workflow contract (`workflow.yaml`), atomic state transitions, empirical usage budgeting, and systemic failure triage.

## Design Principles

1. **Skills + CLI > Workflow YAML > MCP > CUA** — prefer deterministic, inspectable, composable CLIs and declarative contracts over fragile UI automation.
2. **Fast Control Plane, Bounded Sidecars** — separate lightweight heartbeat/triage/dispatch ticks from heavy verification, review, and reporting workers.
3. **Never Fabricate Telemetry** — track real local rolling windows (`5h` / `7d`) and empirical `hit_limit` events; mark unmeasured harnesses explicitly as `measured: false`.
4. **Failure Is Data** — classify every failure (`reconciled_completed`, `superseded`, `rate_limit`, `auth_required`, `sandbox_blocked`, `command_not_found`, `timeout_unresponsive`, `process_crash`) and apply explicit recovery/RCA policies instead of collapsing everything into red errors.
5. **Atomic State, Zero External Dependencies** — pure Node.js ESM with temp-file + rename atomic writes.

## Planned Layout

```text
turnmesh/
  workflow.example.yaml   # Declarative loop, harness, budget & RCA contract
  package.json            # Zero-dependency Node ESM package
  docs/
    architecture.md       # Systemic component & loop overview
```

## Status

`v0.1.0` — initial public-ready repository scaffold. Core modules (`triage`, `budget`, `dispatch`, `machine`) are being extracted cleanly from the local prototype without private paths, notes, or live state.
