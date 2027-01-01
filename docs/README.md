# TurnMesh guides

You have a branch with a partial change and an interrupted task. Start with the [panel guide](panel.md) to see which records exist. Check the [recovery rehearsal](continuity-pilot.md) before retrying a publication with an unknown result.

This index follows the checkout you are reading. On `main`, it can describe unreleased changes. For a released version, read the files at its tag and check the [changelog](../CHANGELOG.md).

## Using Core

- [Quickstart](quickstart.md) covers the demo, a task in your own repository and several tools.
- [Local panel](panel.md) explains sample data, project records and isolated observation.
- [Parallel tools](research/harness-capabilities.md) compares planner slots, local commands, return channels and unverified account limits.
- [Archive contents and checks](distribution.md) covers the checkout, the npm package and an [account-free task](../examples/tasks.json).
- [Decisions](decisions.md) covers rules, optional model calls, costs and fallback behavior.
- [External reviews](external-reviews.md) explains opt-in review and its limits.
- [Optional memory](memory.md) describes the notes a later session can read.

[TurnMesh Remote](https://github.com/crbazevedo/turnmesh-remote) is a separate, optional project. Its manual exercise and offline models do not enable remote control of Core.

## What leaves the machine

The demo uses sample data. A standalone `run` with `--yes` passes a prompt and a working directory to the configured tool. That tool can send project data to its provider. Inspect all retained worktrees, branches and checks before integration. A completed task alone gives no permission to merge.

The decision command can send the supplied JSON to its provider. An external review can send changed content. Read the linked guides before using either with private data. The local panel listens on loopback.

## Reference

- [Architecture](architecture.md) describes ownership and [where records live](architecture.md#where-records-live).
- [Claims and evidence](claims.md) links public statements to their checks.
- [Specifications](specs/) record contracts at the time of each change. Consult the [roadmap](../roadmap.json) and [generated backlog](../BACKLOG.md) for current status.
- Run `node src/cli.mjs --help` from the repository root for command syntax. The [site](index.html) gives an overview.

## Contributing

Read [AGENTS.md](../AGENTS.md), the [editorial guide](../EDITORIAL.md) and the [README standard](readme-standard.md). Add new entry guides here. Run `node --test test/documentation.test.mjs` in a Git checkout to check the index, static links, named anchors and backlog projection. Run `npm test` for the full suite. The checks cannot verify external pages or judge what a sentence promises.

## History and experiments

The [research reports](research/) and rehearsals describe specific revisions and test settings. Check their assumptions before applying a result to a different system.

- [Interrupted publication and recovery](continuity-pilot.md) and [panel rehearsal](panel-pilot.md) use disposable processes. A real transfer still needs host evidence and approval.
- [Task versions during a handoff](research/handoff-version.md), [cancellation](research/harness-lifecycle.md) and [scheduling parity](research/scheduling-parity.md) describe the baselines they examined.
- [Retrospectives](../RETROS.md) and [planning records](../rituals/) preserve earlier decisions and measurements.
