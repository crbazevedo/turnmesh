# TurnMesh — Agent Contract (`AGENTS.md`)

For any AI tool (Claude, Antigravity, Grok, Gemini, Codex) working in this repository or taking over coordination. TurnMesh coordinates several AI coding tools from the command line: one of them holds the coordinator role, and the others get tasks.

## Start here

**Resuming or planning?** Check the request, project, approved Core revision and available access first. A read-only inspection ends with a report. Skip setup, demo, state access, tracking, dispatch and publication in that mode. If the project cannot be read, report the missing access and wait. Never use memory to fill that gap.

Follow this route once. Continue at the next unread source if the current one sent you here.

1. Read [README.md](README.md) for capabilities and limits.
2. Read the [master protocol](skills/turnmesh/SKILL.md) for role and authority.
3. Read the target's raw `roadmap.json` for goals, dependencies and contracts. Its generated `BACKLOG.md` can cross-check status. It cannot establish eligibility.
4. Use the [program procedure](skills/turnmesh-program/SKILL.md) and [workflow](workflows/program.yaml) for the decision. Report the evidence and gaps. The workflow grants no authority.

For a fresh session or return, use the [entry and recovery checks](docs/specs/TMR-251.md) within this route. Inspect before enabling anything.

## Local setup when authorized
Needs Node 20 or later and Git. There are no packages to install. `turnmesh` is not on the `PATH` of a clone, so type `node src/cli.mjs` where a document says `turnmesh`.

```bash
node src/cli.mjs doctor          # what works on this machine, what is unknown, what to do next
node src/cli.mjs demo            # an outage, a handover and a replay, with no AI tool and no quota
node src/cli.mjs onboard         # find your AI tools, say what you have, list what does not work yet
node src/cli.mjs                 # every command and its arguments
```

After setup, follow the entry route above.

For changes affecting how work moves between harnesses, consult the [managed work protocol](docs/architecture.md#managed-work-protocol-v1). It describes the design target. Current project rules and granted permissions remain in force.

For responsibility across sessions and delegated work, see [accountable cases v1](docs/architecture.md#accountable-cases-v1). This is a design target. Keep using the current task, review and authority rules.

For a managed planning tick or a material change, revalidate the entry route and resume at the first affected checkpoint.

## Core principles
1. **CLI first:** workflows declare the order. Use skills and the CLI for each step, then a supported MCP integration. Computer use is the last resort. `workflow.example.yaml` is an example.
2. **Never fabricate telemetry:** usage nobody measured stays `measured: false`.
3. **Atomic writes only:** every state JSON write goes through `src/atomic.mjs`.
4. **Never dispatch a disabled tool:** respect `enabled: false`.
5. **Ask a person before** publishing, releasing, spending money, using credentials or deleting their data.
6. **No secrets or personal paths** in commits: no home folders, emails, tokens or live state (`jobs/`, `last-*.json`, `usage-ledger.jsonl`).
7. **Track the work:** mark a task as started before editing files, and close it only with evidence.

## Taking over coordination
Keep the project’s private state folder outside every checkout. `events.jsonl` records the history and `pointers.json` lists the live tasks. Follow the [storage guide](docs/architecture.md#where-records-live) to keep standalone runs, isolated publications and telemetry separate.

1. **Check authority on the trusted host.** A valid holder token can refresh the heartbeat on status. For passive inspection use the host procedure in [remote reconciliation](docs/specs/remote-reconciliation.md). For authorized operation use `node src/cli.mjs coordinate <state-dir> status`. `fenced: true` means changing state needs the lease token in `TM_LEASE`. Only the authorized holder may receive it through a protected private channel. Keep it out of prompts, briefs, logs and commits. Never use an ACK or ticket as proof of control. Older automatic adapters reused a visible ticket as a credential (#234). Treat those records as sensitive and retire the grants offline. Keep the [private delivery drill](docs/specs/private-credentials.md) out of operational transfers. A missing record can also produce `coordinator: null` with `fenced: false`. Verify the project binding and current vacancy independently. Once the user confirms you are the only one coordinating, take it with `node src/cli.mjs coordinate <state-dir> claim <tool>`: it prints your token once, and is refused if the role is held. See the Takeover Checklist in `skills/turnmesh-handoff/SKILL.md`.
2. **Read the history:** `node src/cli.mjs replay <state-dir>/events.jsonl`.
3. **Follow `skills/turnmesh-handoff/SKILL.md`,** including its Takeover Checklist: start the recurring tick and the watcher, check the loops, and report every loop that is offline or overdue.
4. **Work:** `coordinate <state-dir> add '{"id":"T-1","project":"demo","title":"..."}'`, then `start T-1 <tool>`, then `close T-1 "<evidence>"`.

For isolated automatic switches use the [verified local protocol](docs/specs/verified-switch.md). Discard refused offers. On uncertain writes inspect the authoritative grant before any recovery. Only a completed cycle on the installed grant permits stopping the pinned retired session.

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

Follow [the remote SDLC skill](skills/turnmesh-remote-sdlc/SKILL.md) for a proposed change when live coordination is inaccessible. It does not grant a lease or replace live tracking. Record the work on GitHub before editing, keep changes in a draft PR, and run the remote reconciliation check before landing. A current, confirmed absence of a coordinator satisfies only the contact step. Unknown presence still blocks landing. All existing review, authorization and release gates still apply.

## Layout
- `src/` — the program; `src/cli.mjs` is the entry point. Each module has tests in `test/`.
  - Coordination: `coordinator`, `handoff`, `events`, `panel`.
  - Choosing work: `scheduler`, `router`, `slots`, `dispatch-policy`, `decompose`, `contract`.
  - Outer loops: `loop-policy`, `loop-fsm`, `loop-health`, `loop-metrics`, `discovery`, `routines`.
  - Quality: `review`, `external-review`, `land-gate`, `outcome`, `qa`, `eval`, `rca`, `secret-scan`.
- `skills/` — how to do each kind of work: `turnmesh` (protocol), `-handoff`, `-decompose`, `-proactive`, `-intake`, `-qa`, `-rca`, `-expert-unblock`, `-roadmap-replan`, `-memory`.
- `kb/` — failure modes, errand routines and decision questions. `workflows/` — the outer loops as YAML.
- `docs/` — start at `docs/architecture.md`; `docs/claims.md` says which code backs each public claim.
- `panel/` — the live view: `node src/cli.mjs panel --sample` shows it with an invented project.
