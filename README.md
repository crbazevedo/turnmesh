# TurnMesh

[![CI](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml/badge.svg)](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-106452)](https://crbazevedo.github.io/turnmesh/)

You have three coding agents open. One runs out of quota in the middle of a task. Another edits the same files as the third. An hour later, nobody can say what was finished.

TurnMesh is a command-line tool that keeps that work in order: who is doing what, in which copy of the code, and what the log says really happened.

For read-only planning or resume, follow [AGENTS.md](AGENTS.md) and skip the setup and demo commands.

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

The [Quickstart](docs/quickstart.md) walks through the demo, your own task and several tools, with expected output and common failures. This example needs Claude Code, installed and signed in, on macOS or Linux. It uses your account and your quota. Inside your project (a git repository with a commit), write `tasks.json`, or let `node ../turnmesh/src/cli.mjs init` write a first one:

```json
{ "tools": { "claude": {} }, "tasks": [{ "id": "docs", "prompt": "Document the public functions", "files": ["src/"], "check": ["npm", "test"] }] }
```

With the clone next to your project (change the path if not):

```bash
node ../turnmesh/src/cli.mjs doctor                 # what works here, and what to do next
node ../turnmesh/src/cli.mjs run tasks.json         # shows the plan, starts nothing
node ../turnmesh/src/cli.mjs run tasks.json --yes   # starts it
```

- A task that succeeds ends as `DONE`, and `changes in` names the folder with the work: your files are not touched. Where the output says `turnmesh`, type `node ../turnmesh/src/cli.mjs`.
- `files` is what the task may change, and `check` is the command that must pass. Both are optional. A task without them is reported as not checked.
- `"dependsOn": ["docs"]` makes a task wait, then start from that work.
- `{ "story": "<id>" }` takes the prompt and the files from the contract in your committed `roadmap.json`. The story's status must be `pronta` (ready).
- Other tools work too: give each one its `bin` and its `args`, with `{prompt}` where the text goes.

### Antigravity

`run` does not know Antigravity's own API. It assumes that **you run a local program (a bridge) that speaks the protocol below** and passes each task to Antigravity. TurnMesh does not include one. Add `"antigravity": {}` to `tools`, set `TURNMESH_ANTIGRAVITY_URL` to the bridge's `http` address on this computer and, if it wants one, `TURNMESH_ANTIGRAVITY_TOKEN` (8 characters or more).

- Each task is one `POST` of `{ "taskId", "prompt", "folder" }`, with `Authorization: Bearer <token>` if set. The bridge edits files in `folder` and answers only when the work has ended.
- The answer is HTTP 200 with `{ "status": "done" | "failed" | "quota", "output": "text" }`. HTTP 429 also means out of quota, and 401 or 403 a wrong token.
- A closed address, no quota or no answer in time fails the task with that reason. Changes already in its folder are kept.
- Stopping or timing out only closes the connection. Antigravity may still be writing in the folder.
- TurnMesh reads these two variables from its own environment and does not pass them on to tools or checks.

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
- **A silent coordinator** is noticed when you run `turnmesh handoff-watch <state-dir>` on a schedule outside the coordinator. After 20 minutes without a sign of life (`--limit`), it opens a handoff to an available tool and prints what to tell it. You open that session: the role does not move by itself. The coordinator shows it is alive with `turnmesh heartbeat <state-dir>`, adding `--busy <minutes>` before a long task.
- **A recording of each handoff**, if your own program runs it with `runHandoff` from `src/handoff.mjs`. Pass `record: panelRecorder({ url, dir })`, where `url` is a running panel and `dir` is the folder for the videos. Your program must also write `projectHandoff(events)` to `last-handoff.json` in the state folder, so the panel can draw it. It needs [Playwright](https://playwright.dev) and its Chromium, which TurnMesh does not install. Without them the handoff goes on and records why there is no video. Rehearsals are not filmed, and `handoff-watch` does not film. To try it on sample data: `node examples/record-handoff.mjs`.
- **When to ask a model, and when to use a rule:** [`docs/decisions.md`](docs/decisions.md).

## Tools

| Tool | Role in the planner | Started by `run` | Usage |
|---|---|---|---|
| Claude Code | Review, specs, complex code | Built in | `unmeasured` |
| Antigravity | Code, interface, review | [Through a local address you set](#antigravity) | `unmeasured` |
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

- [Guide index](docs/README.md) · [Optional Remote project](https://github.com/crbazevedo/turnmesh-remote) · [Site](https://crbazevedo.github.io/turnmesh/) · [Architecture](docs/architecture.md) · [The panel](docs/panel.md) · [Changelog](CHANGELOG.md)
- [Notes in Markdown, if you want them](docs/memory.md) · [Claims and their sources](docs/claims.md)
- Before a change: `npm test`, and the [editorial principles](EDITORIAL.md) for anything people read.
- License: [MIT](LICENSE)
