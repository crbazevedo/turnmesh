# TurnMesh — Agent Contract (`AGENTS.md`)

For any AI tool (Claude, Antigravity, Grok, Gemini, Codex) working in this repository or taking over coordination. TurnMesh coordinates several AI coding tools from the command line: one of them holds the coordinator role, and the others get tasks.

## Start here
Needs Node 20 or later and Git. There are no packages to install. `turnmesh` is not on the `PATH` of a clone, so type `node src/cli.mjs` where a document says `turnmesh`.

```bash
node src/cli.mjs doctor          # what works on this machine, what is unknown, what to do next
node src/cli.mjs demo            # an outage, a handover and a replay, with no AI tool and no quota
node src/cli.mjs onboard         # find your AI tools, say what you have, list what does not work yet
node src/cli.mjs                 # every command and its arguments
```

Then read, in this order: `README.md`, `skills/turnmesh/SKILL.md` (the working protocol), `roadmap.json` (the stories and their contracts; `BACKLOG.md` is generated from it).

For changes affecting how work moves between harnesses, consult the [managed work protocol](docs/architecture.md#managed-work-protocol-v1). It describes the design target. Current project rules and granted permissions remain in force.

For responsibility across sessions and delegated work, see [accountable cases v1](docs/architecture.md#accountable-cases-v1). This is a design target. Keep using the current task, review and authority rules.

For managed entry, resume and planning, use the [program procedure](skills/turnmesh-program/SKILL.md). The workflow orders the checks. It grants no authority.

## Core principles
1. **CLI first:** prefer `skills + CLI > workflow.yaml > MCP > CUA` (computer use).
2. **Never fabricate telemetry:** usage nobody measured stays `measured: false`.
3. **Atomic writes only:** every state JSON write goes through `src/atomic.mjs`.
4. **Never dispatch a disabled tool:** respect `enabled: false`.
5. **Ask a person before** publishing, releasing, spending money, using credentials or deleting their data.
6. **No secrets or personal paths** in commits: no home folders, emails, tokens or live state (`jobs/`, `last-*.json`, `usage-ledger.jsonl`).
7. **Track the work:** mark a task as started before editing files, and close it only with evidence.

## Taking over coordination
The state is in one folder (the *state folder*, outside this repository): `events.jsonl` is the history, `pointers.json` the live tasks.

1. **See who holds the role:** `node src/cli.mjs coordinate <state-dir> status`. `fenced: true` means changing state needs the lease token in `TM_LEASE`. Only the authorized holder may receive it through a protected private channel. Keep it out of prompts, briefs, logs and commits. Never use an ACK or ticket as proof of control. The legacy automatic adapter still reuses its ticket as a credential (#234). Treat its records as sensitive and keep that adapter out of operational transfers. `coordinator: null` with `fenced: false` means nobody holds the role. Once the user confirms you are the only one coordinating, take it with `node src/cli.mjs coordinate <state-dir> claim <tool>`: it prints your token once, and is refused if the role is held. See the Takeover Checklist in `skills/turnmesh-handoff/SKILL.md`.
2. **Read the history:** `node src/cli.mjs replay <state-dir>/events.jsonl`.
3. **Follow `skills/turnmesh-handoff/SKILL.md`,** including its Takeover Checklist: start the recurring tick and the watcher, check the loops, and report every loop that is offline or overdue.
4. **Work:** `coordinate <state-dir> add '{"id":"T-1","project":"demo","title":"..."}'`, then `start T-1 <tool>`, then `close T-1 "<evidence>"`.

Exit code 3 means this session no longer coordinates: stop.

## Changing this repository
Feature branch, pull request, green CI, a review by a session that did not write the change, squash merge. A pull request whose title ends in a story id, such as `(TM-101)`, must pass `node src/cli.mjs land-gate <story-id> origin/main`.

```bash
node --test                            # unit and integration tests
node src/cli.mjs soak                  # real subprocesses and Git worktrees
node src/cli.mjs release-check         # what CI checks before a release
node src/secret-scan.mjs .             # no secrets or personal paths
node src/cli.mjs rca "<symptom>"       # look up a failure before retrying it
```

### Remote work without access to the state folder

Follow [the remote SDLC skill](skills/turnmesh-remote-sdlc/SKILL.md) for a proposed change when live coordination is inaccessible. It does not grant a lease or replace live tracking. Record the work on GitHub before editing, keep changes in a draft PR, and reconcile with the live coordinator before landing. All existing review, authorization and release gates still apply.

## Layout
- `src/` — the program; `src/cli.mjs` is the entry point. Each module has tests in `test/`.
  - Coordination: `coordinator`, `handoff`, `events`, `panel`.
  - Choosing work: `scheduler`, `router`, `slots`, `dispatch-policy`, `decompose`, `contract`.
  - Outer loops: `loop-policy`, `loop-fsm`, `loop-health`, `loop-metrics`, `discovery`, `routines`.
  - Quality: `review`, `external-review`, `land-gate`, `outcome`, `qa`, `eval`, `rca`, `secret-scan`.
- `skills/` — how to do each kind of work: `turnmesh` (protocol), `-handoff`, `-decompose`, `-proactive`, `-intake`, `-qa`, `-rca`, `-expert-unblock`, `-roadmap-replan`, `-memory`.
- `kb/` — failure modes, errand routines and decision questions. `workflows/` — the outer loops as YAML.
- `docs/` — start at `docs/architecture.md`; `docs/claims.md` says which code backs each public claim.
- `panel/` — the live view: `node src/cli.mjs panel <state-dir> --sample` shows it with an invented project.
