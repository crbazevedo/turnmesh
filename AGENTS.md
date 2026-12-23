# TurnMesh — Agent Contract (`AGENTS.md`)

Instructions for any AI harness (Claude, Antigravity, Grok, Gemini, Codex) operating in this repository.

## Core Principles
1. **CLI-first:** prefer `skills + CLI > workflow.yaml > MCP > CUA`.
2. **Never fabricate telemetry:** unmeasured harnesses stay `measured: false`.
3. **Atomic writes only:** route every state JSON write through `src/atomic.mjs`.
4. **Never dispatch disabled harnesses:** respect `enabled: false` (e.g. `codex` conserving credits).
5. **No secrets or personal paths:** never commit home directory paths, emails, tokens, or live state (`jobs/`, `last-*.json`, `usage-ledger.jsonl`).

## Verification Commands
```bash
npm test                                    # zero-dependency unit & integration suite
npm run demo                                # deterministic outage/chunking/replay demo
npm run soak                                # real subprocess + git worktree soak test
node src/check-slice.mjs <slice-dir>        # assert version/test-script consistency
node src/cli.mjs rca "<symptom>"            # archetype-specialized RCA lookup
```

## Layout
- `src/` — pure control plane (`scheduler`), `events`, `budget`, `chunker`, `triage`, `router`, `worktree`, `runner`, `eval`, `rca`, `adapters`, `check-slice`, `cli`.
- `kb/failure-modes.json` — extensible failure mode catalog.
- `skills/` — `turnmesh-handoff` and `turnmesh-rca` (`SKILL.md`).
- `BACKLOG.md` — live log of real inconsistencies and CS146S-inspired improvements.
