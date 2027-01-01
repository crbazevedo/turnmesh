# What ships with Core

A teammate unpacks the command in an empty directory. The demo works, but can the panel still find its page and can the planner find its workflows? The package test checks those paths without installing dependencies or calling a provider.

## Choose the right source

Use a **Git checkout** for development, the full test suite, release checks, remote reviews and the commands in the [Quickstart](quickstart.md). The default branch can include changes since the latest tag.

Use a **local npm archive** to check the CLI and its bundled resources outside that checkout. This policy describes the archive built from this revision. It makes no claim that a registry package exists. Only the owner can authorize a release. Keep the version, release notes and source revision together when distributing a build.

## Inventory

The [package manifest](../package.json) selects the files. npm also includes its standard metadata, README and license. The [guide index](README.md) describes what the commands do.

<figure>

| Contents | Why they travel together |
|---|---|
| CLI, modules, panel page, knowledge catalogs and workflow files | The CLI resolves these relative to the installed source. |
| Skills, supporting scripts and public examples | Readers can inspect the instructions and practice locally. Some examples require optional tools. |
| Guides, specifications, reports, site assets and contributor instructions | Readers can trace the release to its reference material. Development test paths in the guides refer to a checkout. |
| Core roadmap, generated backlog, changelog and public planning and retrospective records | Default roadmap and ritual commands can read the shipped snapshot. This is historical project material. Supply your own project paths for operations. |
| One package smoke test | An extracted copy can check its resources independently. The repository contains the full development suite. |

<figcaption>CI configuration, the rest of the test suite, Git metadata, working logs, private task inputs and local state stay outside the archive.</figcaption>
</figure>

## Verify an archive

Use a clean, reviewed checkout with Git, Node.js 20 or later, npm, tar and a POSIX shell. Run from the root. No registry access or publishing step is needed.

<figure>

```sh
node --test test/distribution.test.mjs
```

<figcaption>Expect two passing cases. The test copies tracked files into a temporary directory and adds synthetic private markers. It packs, compares every path, extracts the archive and runs both smoke cases. All test folders are disposable.</figcaption>
</figure>

To inspect a candidate yourself, confirm that the checkout has no uncommitted changes. Keep the destination private and outside every checkout.

<figure>

```sh
(
  set -eu
  out=$(mktemp -d)
  printf 'Inspect the archive in %s\n' "$out"
  archive=$(npm pack --offline --ignore-scripts --silent --pack-destination "$out")
  tar -tzf "$out/$archive"
  tar -xzf "$out/$archive" -C "$out"
  cd "$out/package"
  node --test test/package-smoke.test.mjs
)
```

<figcaption>Expect a path, a list under package/ and two passing cases on macOS or Linux. The temporary archive remains available for inspection. A failure stops this sequence.</figcaption>
</figure>

Only build a release candidate from a fresh checkout at the reviewed commit. The manifest uses patterns for source code and documentation. A stray file that matches a pattern can ship from a dirty directory, including ignored files. Inspect the actual inventory and review content before release. A path check cannot prove that a file is safe to share.

## Practice without an account

Use [examples/tasks.json](../examples/tasks.json) from a disposable Git project with an initial commit. Set `CORE_DIR` to the absolute path of the clone or extracted package. Inspect the JSON first. Its only tool is Node, which writes three lines to `NOTES.md`. The check requires a nonempty file.

<figure>

```sh
node "${CORE_DIR:?}/src/cli.mjs" run "$CORE_DIR/examples/tasks.json"
```

<figcaption>The preview ends with “Nothing was started” and a suggested start command. It runs no tool.</figcaption>
</figure>

After reviewing the plan, repeat the same command with `--yes`. Expect `DONE   notes` and `check passed`. Open the retained worktree and verify the three lines, one, two and three. The note is untracked. The original checkout and a branch at the starting commit do not contain the file.

The test uses local Git, a loopback port and a synthetic tool. It cannot demonstrate account access, remote execution or the compatibility of any published release.
