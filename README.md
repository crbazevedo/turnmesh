# TurnMesh

[![CI](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml/badge.svg)](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml)

One coding agent runs out of quota. Another finishes a related task. You need to know where the changes are, which checks ran, and what still needs review.

TurnMesh is a local command-line tool for running coding tasks in separate Git worktrees. The CLI reports worktree locations and checks. The local panel shows recent events and managed project state.

- Preview a plan before starting any tool.
- Set file boundaries, checks, and dependencies for each task.
- Inspect saved changes and replay the recorded task history after an interruption.

For read-only inspection or planning, start with [AGENTS.md](AGENTS.md) and skip setup and execution.

## Try it without an AI account

Use Git and Node.js 20 or later. Cloning needs network access. The demo uses sample data and requires no package installation.

<figure>

```sh
git clone https://github.com/crbazevedo/turnmesh.git && cd turnmesh
node src/cli.mjs demo
node src/cli.mjs panel --sample
```

<figcaption>The demo prints a rehearsed outage. Open http://127.0.0.1:8770/ for a separate sample project. Press Ctrl+C to stop the panel.</figcaption>
</figure>

<figure>
  <img src="docs/assets/panel-sample.png" alt="Sample tasks, tools, and scheduled work in the local TurnMesh panel">
  <figcaption>The panel labels sample data. For your own project, it needs your local records.</figcaption>
</figure>

## Run a task on your project

Use a disposable Git project with an initial commit beside this clone. For offline practice, follow the [local exercise](docs/quickstart.md#local-practice-without-an-account). It uses the [included task](examples/tasks.json) and Node.js. For the real example, sign in to Claude Code on macOS or Linux. Its preset requests `--permission-mode acceptEdits` and uses your quota. It can send project data to its provider. The [Quickstart](docs/quickstart.md) includes setup, expected output and a second tool.

<figure>

```json
{
  "tools": { "claude": {} },
  "tasks": [{ "id": "notes", "prompt": "Create NOTES.md with three short lines about this project", "files": ["NOTES.md"], "check": ["test", "-s", "NOTES.md"] }]
}
```

<figcaption>In the practice project, save this as tasks.json only if the name is free. The check requires a nonempty file. Review the content yourself.</figcaption>
</figure>

<figure>

```sh
node ../turnmesh/src/cli.mjs run tasks.json
```

<figcaption>From a Git project next to the TurnMesh clone, this prints a plan after you create tasks.json. It starts no tools.</figcaption>
</figure>

After reviewing the plan, start the task with `node ../turnmesh/src/cli.mjs run tasks.json --yes`.

## Read the result

Each attempt starts in a separate worktree. A dependent task starts from the combined work of its prerequisites. Inspect the folder after `changes in` for edits and untracked files. Check any reported `branch` against the starting commit too. Both can appear even when the branch has no new commits. A task can finish with `changed no files`. Review each attempt and the checks before integrating anything.

After a quota error, another configured tool can retry the task only if it is eligible and available. Without one, look for `FAILED` and check which tasks never started.

A file check runs after the work. The tool keeps its own permissions. A completed task can still need review, including checks on the combined result. A retry can start from the base even when an earlier attempt left useful changes.

## Tool support

Claude Code has a built-in command. Other local CLIs need a configured `bin` and `args` with `{prompt}`. Compare [parallel work and tool limits](docs/research/harness-capabilities.md). The sample in `dispatch-plan` gives Antigravity, Claude Code, Codex and Grok two planning slots each. No tool gets a bonus for its name. Pass a local fleet with roles and capacity to choose who can work or review. Keep a temporary pause there with `enabled: false`. Planning never starts a tool. Standalone tasks use a separate router. Missing quota readings stay unknown.

Try `node src/cli.mjs onboard --have codex --preview build` for a first assignment without granting access. Add `--disabled codex` to rehearse a pause. See [how a proposal is reviewed](docs/specs/TMR-324.md) before turning local experience into project policy.

### Antigravity

Supply your own local bridge. Set `TURNMESH_ANTIGRAVITY_URL` to its local HTTP address, optionally set `TURNMESH_ANTIGRAVITY_TOKEN` (at least eight characters), and add `"antigravity": {}` to `tools`. TurnMesh sends a POST with `taskId`, `prompt`, and `folder` and uses bearer authentication when configured.

The bridge edits files in that folder. After the work ends, it returns HTTP 200 with a `status` of `done`, `failed`, or `quota`, plus text in `output`. HTTP 429 signals exhausted quota. HTTP 401 or 403 signals authentication failure. A timeout closes the connection. The tool may still be writing to the folder.

## Local coordination and Remote

A standalone `run` records its own attempts. It can launch a tool outside the managed coordinator lease. A managed project has separate rules for coordinator authority and acceptance. You supply the schedule for recurring work. See [Architecture](docs/architecture.md) and [The local panel](docs/panel.md).

[TurnMesh Remote](https://github.com/crbazevedo/turnmesh-remote) is a separate, optional project with offline experiments. Core works independently. The local panel does not provide remote access. The [managed work protocol](docs/architecture.md#managed-work-protocol-v1) describes the plan for sharing work across sessions. Its target behavior is still under development.

## Guides and project status

[Guide index](docs/README.md) · [Website](https://crbazevedo.github.io/turnmesh/) · [Architecture and diagram](docs/architecture.md) · [Optional model calls and spending](docs/decisions.md#before-running-a-decision)

The [package guide](docs/distribution.md) explains how to test an archive offline. The default branch may include unreleased work. For a specific release, read the documentation at its tag. Commands and file formats may change before 1.0.

- [Releases](https://github.com/crbazevedo/turnmesh/releases) · [Changelog](CHANGELOG.md) · [Claims and evidence](docs/claims.md)
- [Decisions](docs/decisions.md) · [Optional memory](docs/memory.md) · [External reviews](docs/external-reviews.md)
- [Roadmap](roadmap.json) · [Generated backlog](BACKLOG.md) · [Specifications](docs/specs/) · [Panel rehearsal](docs/panel-pilot.md)
- [Contributor instructions](AGENTS.md) · [Editorial guide](EDITORIAL.md) · [MIT license](LICENSE)
