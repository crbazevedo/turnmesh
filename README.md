# TurnMesh

[![CI](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml/badge.svg)](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-106452)](https://crbazevedo.github.io/turnmesh/)

You have three coding agents open. One runs out of quota in the middle of a task. Another edits the same files as the third. An hour later, nobody can say what was finished.

TurnMesh is a command-line tool that keeps that work in order: who is doing what, in which copy of the code, and what the log says really happened.

## Why

- **Tasks do not overwrite each other.** `run` gives each task its own git worktree and can check it against the files you list. A failed task keeps its work.
- **The record survives.** Task changes go to a plain log, `events.jsonl`. `replay` rebuilds the state from it after a crash or a lost context.
- **Unknown stays unknown.** A number nobody measured is shown as not measured, never as zero or as a guess.

## See it

```bash
git clone https://github.com/crbazevedo/turnmesh.git && cd turnmesh
node src/cli.mjs demo
node src/cli.mjs panel --sample
```

`demo` explains a scripted run in plain words. `panel --sample` prints:

```text
Sample data. Panel at http://127.0.0.1:8770/ (Ctrl+C stops it)
```

<figure>
  <img src="docs/assets/panel-sample.png" alt="The panel: AI tools around a core, tasks as moving dots, and a ring of outer loops">
  <figcaption>The panel with its invented sample project. Each dot is a task. The outer ring shows when each loop last ran.</figcaption>
</figure>

You need **Node.js 20 or later** and `git`. No account, no install step, no runtime dependencies.

## Run your own tasks

This example needs Claude Code, installed and signed in, on macOS or Linux. It uses your account and your quota. Inside your project, write `tasks.json`, or let `node ../turnmesh/src/cli.mjs init` write a first one:

```json
{ "tools": { "claude": {} }, "tasks": [{ "id": "docs", "prompt": "Document the public functions", "files": ["src/"], "check": ["npm", "test"] }] }
```

With the clone next to your project (change the path if not):

```bash
node ../turnmesh/src/cli.mjs doctor                 # what works here, and what to do next
node ../turnmesh/src/cli.mjs run tasks.json         # shows the plan, starts nothing
node ../turnmesh/src/cli.mjs run tasks.json --yes   # starts it
```

- `files` is what the task may change, and `check` is the command that must pass. Both are optional. A task without them is reported as not checked.
- `"dependsOn": ["docs"]` makes a task wait, then start from that work.
- `{ "story": "<id>" }` takes the prompt and the files from the contract in your committed `roadmap.json`. The story's status must be `pronta` (ready).
- Other tools work too: give each one its `bin` and its `args`, with `{prompt}` where the text goes.

## How it works

<figure>

```text
  workflows (YAML)      what happens, in which order, and where it stops
        │
  control plane         picks the task, the tool and the free slot
        │
  skills + CLIs         do the work, each in its own worktree
        │
  event log             what happened: replay, panel, statistics
```

<figcaption>Rules decide the flow. Agents do the work. The log keeps the facts.</figcaption>
</figure>

- **Outer loops** look for the next work: bugs, research, retros, self-improvement. They are definitions. Your agent runs them; TurnMesh starts nothing on a timer.
- **Loop health** tells a loop that is late from one that is waiting for a reason, and from one that left no record (`loop-health`).
- **One coordinator at a time.** With a lease in place, `coordinate` refuses changes from any session that does not hold it.
- **When to ask a model, and when to use a rule:** [`docs/decisions.md`](docs/decisions.md).

## Tools

| Tool | Role in the planner | Started by `run` | Usage |
|---|---|---|---|
| Claude Code | Review, specs, complex code | Built in | `unmeasured` |
| Antigravity | Code, interface, review | With your `bin` and `args` | `unmeasured` |
| Grok | Code, review | With your `bin` and `args` | `unmeasured` |
| Gemini | Research, evaluations | With your `bin` and `args` | `unmeasured` |
| Codex | Off by default | With your `bin` and `args` | `unmeasured` |

Out of reviewers? A free model or GitHub can review a pull request, if you turn it on: [`docs/external-reviews.md`](docs/external-reviews.md).

TurnMesh ships no quota reader. Usage is measured only from the readings you give it.

## Limits

- It is early: before 1.0, commands and files can change.
- A task started by `run` has every permission its own tool gives it. The file check comes after the work; it is not a sandbox.
- Releases, spending, credentials and deleting user data belong to a person. That is a rule for agents, not a lock.
- The panel answers only on your computer. It shows what is in the state folder; without a log, it has little to show.

## More

- [Guides](https://crbazevedo.github.io/turnmesh/) · [Architecture](docs/architecture.md) · [The panel](docs/panel.md) · [Changelog](CHANGELOG.md)
- [Notes in Markdown, if you want them](docs/memory.md) · [Claims and their sources](docs/claims.md)
- Before a change: `npm test`, and the [editorial principles](EDITORIAL.md) for anything people read.
- License: [MIT](LICENSE)
