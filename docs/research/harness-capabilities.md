# What can run at the same time?

<!-- TM-219. Compare native delegation with the existing planner, router and standalone runner.
Keep one row per named tool. Annotate unverified account and host behavior. Do not change
routing, add a bridge, use credentials or start real providers. Revert this report and its
checks together if they drift. Run node --test docs/research/harness-capabilities.test.mjs.
C1 checks source coverage, capacity, start and result paths against the configured tools.
C2 checks explicit unknowns and disabled entries. -->

You have two ready tasks and one reviewer. A planner can recommend two assignments even when the account has no quota left. Before starting either task, identify the command, its permissions, its return channel and who can accept the result.

## Three kinds of concurrency

- **Planner** is the configured ceiling in [dispatch-plan](../../src/dispatch-policy.mjs). Planning launches nothing. Eligibility, current assignments and supplied readings can reduce available slots.
- **Run** is the default local capacity of one configured tool in one standalone [run](../../src/run.mjs). Each attempt has a Git worktree. The policy for [task kinds](../../src/router.mjs) still applies. A positive integer `capacity` overrides the local default. An entry with `enabled: false` is skipped.
- **Native delegation** happens inside a provider's tool. A local slot can contain more than one agent. Neither count tells you the remaining quota or reserves capacity in another session.

<figure>

| Tool ID | Planner | Run | Local start and eligible example | What returns to Core | Native delegation and source | Verified account limit |
|---|---:|---:|---|---|---|---|
| `antigravity` | 2 | 1 | [User-supplied local bridge](../../src/antigravity.mjs) for code. POST a task ID, prompt and folder. | HTTP response with status and output | [Antigravity](https://antigravity.google/docs/subagents/) can run background subagents concurrently. The bridge protocol belongs to Core. | unknown |
| `claude` | 2 | 2 | [Claude Code preset](../../src/run.mjs) for code or review. Starts `claude -p` and requests `acceptEdits`. | Process exit, logged output and worktree | [Claude Code](https://code.claude.com/docs/en/sub-agents) supports foreground and concurrent background subagents inside a session. | unknown |
| `grok` | 2 | 2 | [Explicit command](../../src/run.mjs) for code or review. No preset. | Process exit, logged output and worktree | [Grok Build](https://x.ai/build) supports parallel subagents. Confirm the actual binary and version before relying on that feature. | unknown |
| `gemini` | 2 | 2 | [Explicit command](../../src/run.mjs) for research. The router excludes code even if the executable can edit files. | Process exit, logged output and worktree | The [legacy CLI](https://geminicli.com/docs/core/subagents/) delegates to specialists. Simultaneous child count unknown. [Google describes a transition](https://geminicli.com/) to Antigravity. Core still treats them as different IDs. | unknown |
| `muse` | 1 | 2 | [Explicit command](../../src/run.mjs) for a permitted reporting task. No bundled client. | A configured process can return an exit status and output. External delivery remains unverified. | Native launcher, delegation, independent sessions and receipts unknown. Only [local roles](../../src/router.mjs) are established. | unknown |
| `codex` | 2 | 2 | [Explicit command](../../src/run.mjs) for code or review if separately authorized. The planner default does not configure a task file. | Process exit, logged output and worktree | [Codex](https://developers.openai.com/codex/subagents/) can gather results from parallel subagents. [Noninteractive execution](https://developers.openai.com/codex/noninteractive/) is a separate interface. | unknown |

<figcaption>Source review on 2027-01-01. The two number columns are local configuration. There were no live provider trials. Neither a named role nor vendor documentation demonstrates access on a particular host.</figcaption>
</figure>

## Choosing a role

The [sample planner](../specs/TMR-326.md) rotates ties by task ID. A supplied fleet keeps its own order on ties. Each entry needs `enabled: true`, a positive integer capacity and a list of roles. A temporary exclusion stays with that local profile. Explicit roles replace the entire list, including an empty list. For older managed entries that omit roles, [slots](../../src/slots.mjs) retains the previous role set. Set `promoCredits: true` on any account with a promotional limit. No name implies a credit plan. If you relied on the former sample limit for Grok, declare that limit locally before planning large tasks.

The planner excludes the named author from a review or audit. A different tool ID alone proves neither reviewer independence nor permission to publish. The standalone router has its own task kinds. A planning slot says nothing about actual execution access.

## From a plan to an attempt

1. Check authorization, repository, tool version, executable path and account on the intended host. These host facts and actual permission grants are unknown here. [Discovery](../../src/init.mjs) covers only part of the table. A detected binary alone establishes no session or quota.
2. An explicit command needs `bin` and `args` with a `{prompt}` placeholder. Use a one-task command that exits. The local bridge instead requires a supplied loopback URL. Giving Antigravity an explicit command selects the ordinary CLI path with a default of two slots.
3. Preview with `run tasks.json`. Only `--yes` starts tools. A tool may use its own credentials and send project data. Each launched process can create further work outside Core's view. The [CLI adapter](../../src/adapters.mjs) captures process output. The [runner](../../src/run.mjs) reports checks and preserved changes separately.
4. Read each attempt's evidence. A timeout can leave termination of descendants or bridge work unknown. Check the [cancellation study](harness-lifecycle.md) before reusing capacity. A completed process or a child summary alone cannot authorize integration.

## What remains to verify

The [managed work protocol](../architecture.md#managed-work-protocol-v1) describes the intended shared capacity and review model. For a real trial, record the observed version, permission boundary, parent and child session identities, concurrent peak, return artifact, measured quota window and evidence of cessation. Keep unknowns explicit. A second session on the same provider can review work independently of the author while still sharing quota and vendor.

Reproduce the local comparison with `node --test docs/research/harness-capabilities.test.mjs`. Expect two passing cases. The tests inject a program finder and only build plans. They do not start the configured commands, contact the bridge or verify vendor services.
