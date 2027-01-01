# Quickstart

Three tracks, in order: see the demo, run your own task, then share work between several tools.

In the expected output, `…` stands for text that differs on your computer. Lines not shown are normal.

## Track 1: the demo

**You need:** Node.js 20 or later and `git`. No AI tool, no account. The clone needs the network.

```bash
git clone https://github.com/crbazevedo/turnmesh.git && cd turnmesh
```

```bash
node src/cli.mjs doctor
node src/cli.mjs demo
```

```text
Core
…ok…node: v…
…ok…git: git version …
Next: node src/cli.mjs demo
TurnMesh demo: a rehearsed outage, on sample tasks. No AI tool is started and no account is used.
  - Outage: claude hit its usage limit, and is due back in 15 minutes.
Why it matters
```

To see the same ideas on screen, start the panel. It keeps running until you press Ctrl+C:

```bash
node src/cli.mjs panel --sample
```

```text
Sample data. Panel at http://127.0.0.1:8770/ (Ctrl+C stops it)
```

| When it fails | What it means | What to do |
|---|---|---|
| `command not found: node` | Node is not installed or not on your `PATH` | Install Node.js 20 or later |
| `doctor` says `too old` | Your Node is older than 20 | Upgrade Node |
| `port 8770 is in use` | Something else listens there, maybe an earlier panel | Add `--port 8771` |

## Track 2: your own task

Use Track 1 and macOS or Linux. For a first run without an account, follow the [local practice variant](#local-practice-without-an-account) after making the project below. For a real run, install Claude Code and sign in. It uses your account and quota. The Claude preset requests `--permission-mode acceptEdits`. The tool may edit files and has every permission its own settings give it.

Start in the `turnmesh` folder. These commands make a small practice project beside it. To use a project of yours, skip this block and `cd` into your project instead; it needs at least one commit. The commands here and in Track 3 find TurnMesh at `../turnmesh`, which works only if your project sits beside the clone. If it does not, type the path of your clone in place of `../turnmesh`.

```bash
cd .. &&
mkdir my-project && cd my-project &&
git init -q &&
echo "A practice project" > README.md &&
git add README.md && git commit -qm "first commit"
```

For an offline run, go directly to [Local practice without an account](#local-practice-without-an-account) once the practice project is ready. The next commands assume Claude Code.

If `mkdir` says `my-project` exists, nothing after it ran, and you are in the folder that holds `turnmesh`. If it is your practice project from an earlier try, `cd my-project` and carry on. If not, run `cd turnmesh`, then run the block again with another name in place of `my-project`.

Ask what works here:

```bash
node ../turnmesh/src/cli.mjs doctor
```

```text
…ok…project: git repository with a commit
…ok…claude: found at …
Next: node …cli.mjs… init
```

Write the task. `files` lists the allowed changes. `check` must pass. Keep private task files out of Git in your own project. The TurnMesh clone's ignore rules stop at its boundary. For an offline exercise use the [local practice variant](#local-practice-without-an-account).

```bash
if [ -e tasks.json ]; then echo "tasks.json exists: not replaced"; else cat > tasks.json <<'EOF'
{
  "tools": { "claude": {} },
  "tasks": [{ "id": "notes", "prompt": "Create NOTES.md with three short lines about this project", "files": ["NOTES.md"], "check": ["test", "-s", "NOTES.md"] }]
}
EOF
fi
```

If it says the file exists and you did not write it for this guide, use another name, here and in the commands below.

`node ../turnmesh/src/cli.mjs init` writes a starter file instead, if you prefer. It never replaces one.

Look at the plan. The untracked task file can trigger a warning about uncommitted changes. Tasks start from a commit. Keep private input out of that commit. This preview starts nothing:

```bash
node ../turnmesh/src/cli.mjs run tasks.json
```

```text
Project: …my-project at commit …
Tool: claude, up to 2 at once: …
Task: notes: notes
      check: test -s NOTES.md
      may change: NOTES.md
Nothing was started. …
To start: turnmesh run tasks.json --yes
```

`turnmesh` is not a command in a clone. Type `node ../turnmesh/src/cli.mjs` where the output says `turnmesh`:

```bash
node ../turnmesh/src/cli.mjs run tasks.json --yes
```

```text
started  notes (claude)
finished notes (claude)
checking notes
DONE   notes
       changes in …my-project-turnmesh…
       check passed
       changed outside its list: nothing
Your own files were not touched. Log: …events.jsonl
```

The CLI reports the check result. The panel can show recent events, but a standalone run has no managed task record to verify. In the example above, open `NOTES.md` in the folder printed after `changes in`. Your original checkout stays separate.

**Read every attempt.** The tool can commit its work, make no edits or leave files behind after a failure.

- `changes in` gives a retained worktree. Run `git status --short` there. Inspect untracked files (marked `??`) as well as staged and unstaged edits.
- `branch` names a branch to compare with the starting commit. Both labels can appear even if the branch has no new commits. In local practice, `NOTES.md` is untracked and integrating the branch alone would miss it. If the tool committed all the work, you may see just a branch. Review its log and diff.
- `left by the check in` points to files the check left behind. `changed no files` means there were no tool edits to inspect in that result.
- `not checked` lists a missing command or file boundary. `DONE` alone cannot tell you whether either ran.

Review the diff and the checks before integrating any change. A passing file check proves only that the named file is nonempty. A retry can start from the original base, so inspect earlier work before repeating it. A real tool may take a few minutes; the limit is 30, or the `minutes` you set in the file.

| When it fails | What it means | What to do |
|---|---|---|
| `the program "claude" was not found` | Claude Code is not on your `PATH` | Install it, or give the tool a `bin` and `args` (Track 3) |
| `is not inside a git project` or `has no commit yet` | A task starts from your last commit | Run `git init`, add your files, commit |
| `Author identity unknown` from `git commit` | Git does not know your name | Set `user.name` and `user.email` with `git config`, then run `git commit -qm "first commit"` |
| `Could not read tasks.json` | The file is missing or is not valid JSON | Run from the project folder; check commas and quotes |
| `FAILED notes`, `check did not pass` | The tool ended, but your command failed | Read the file named after `what the check said` |
| `changed outside its list` names a file | The tool touched a file not in `files` | Look at the work; widen `files` if it was right |
| `FAILED notes` for any other reason | The tool itself failed, for example not signed in | Read the file named after `what it said`; run `claude auth status` |

## Track 3: several tools

**You need:** Track 2, and its `my-project` folder. A second AI command line is needed only for real work: here a script stands in for it, so you can see the split first. Claude Code has no stand-in: `notes` goes to your real one, which uses your account and quota.

Write the second tool and the task file, then look at the plan. This starts nothing:

```bash
if [ -e ../second-tool.sh ]; then echo "second-tool.sh exists: not replaced. The real run will execute it: read it first, or rename it and paste this again"; else
  printf '#!/bin/sh\necho "from the second tool" > SECOND.md\n' > ../second-tool.sh
  chmod +x ../second-tool.sh
fi
if [ -e two.json ]; then echo "two.json exists: not replaced"; else cat > two.json <<'EOF'
{
  "tools": { "claude": {}, "second": { "bin": "../second-tool.sh", "args": ["{prompt}"] } },
  "tasks": [
    { "id": "notes", "prompt": "Create NOTES.md with three short lines about this project", "files": ["NOTES.md"], "check": ["test", "-s", "NOTES.md"] },
    { "id": "second", "prompt": "Create SECOND.md with one line", "files": ["SECOND.md"], "check": ["test", "-s", "SECOND.md"] }
  ]
}
EOF
fi
node ../turnmesh/src/cli.mjs run two.json
```

If it says `second-tool.sh` exists and you did not write it for this guide, use another name here and in `bin` before you run with `--yes`.

```text
Task: notes: notes
Task: second: second
Nothing was started. …
To start: turnmesh run two.json --yes
```

If it says `two.json` exists and you did not write it for this guide, use another name in both places. When the plan is what you want, start it. **This starts your real Claude Code and spends quota:**

```bash
node ../turnmesh/src/cli.mjs run two.json --yes
```

```text
started  notes (claude)
started  second (second)
DONE   notes
DONE   second
```

To use a real tool, rename `second`, set `bin` to its program and `args` to the options that make it do one task and exit, with `{prompt}` where the text goes. The tool's own help lists them. TurnMesh has a built-in command for Claude Code only. Antigravity needs a bridge: see [the README](../README.md#antigravity).

See [parallel tools](research/harness-capabilities.md) for the planner, standalone run and native session limits. TurnMesh chooses from the tools in the file. A task cannot pick its own tool. If TurnMesh recognizes a quota error, another configured tool can retry the task in this run only if it is eligible and has capacity. With no available alternative, the task can end as `FAILED`. Queued work can report `it was never started`. Inspect the earlier attempts before retrying. Use `"dependsOn": ["notes"]` to make one task start from another's work.

| When it fails | What it means | What to do |
|---|---|---|
| `needs "bin" and "args", with {prompt}` | TurnMesh does not know this tool's command | Add both |
| `the program "…" was not found` | `bin` is wrong, or the script is not executable | Check the path and `chmod +x` |
| `none of the tools takes "code" tasks` | A tool named `gemini` takes only non-code work, and `code` is the default | Add another tool |
| `Note: … may change the same files` | Two tasks could conflict when you combine them | Separate their `files`, or add `dependsOn` |

## Local practice without an account

Start in the disposable `my-project` folder after the first commit in [Track 2](#track-2-your-own-task). Use macOS or Linux with Node.js 20 or later. The [shipped task](../examples/tasks.json) starts Node itself to write three lines. It needs no model, account or network. Leave Claude Code and Track 3 for a separate exercise.

<figure>

```sh
node ../turnmesh/src/cli.mjs run ../turnmesh/examples/tasks.json
```

<figcaption>Expect “Tool: practice” and “Nothing was started”. Check the plan before continuing.</figcaption>
</figure>

<figure>

```sh
node ../turnmesh/src/cli.mjs run ../turnmesh/examples/tasks.json --yes
```

<figcaption>Expect “DONE   notes”, “changes in”, a branch and “check passed”. Open NOTES.md in the printed folder. Its lines should read one, two and three.</figcaption>
</figure>

For your own exercise, copy the JSON to a new file outside the checkout. Edit the Node command and the file boundary and check together. Changing the prompt alone cannot change this fixed stand-in. Use your new file path in the preview and start commands. See [the package guide](distribution.md) if you are using an extracted archive.

<!-- TM-193 acceptance. Keep the three tracks in sequence with setup, expected output
and failure recovery. Run test/quickstart.test.mjs on a clean copy with stand-ins.
Check the README and site against the first task. Record time and obstacles for a
fresh reader reaching demo and a checked task within ten minutes. Keep existing
files and permissions intact. Revert the documentation and checks together. -->
