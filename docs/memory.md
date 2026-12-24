# Canonical memory (optional)

TurnMesh runs without this. No command reads or writes a memory folder, and nothing is reduced when you have none. The routine that tidies a memory folder (`maintain-obsidian-kb` in `kb/routines.json`) files nothing in a project without one. It is a convention for people and agents who want the *why* of their work to outlive a session.

Pick one: [no memory folder](#path-1-no-memory-folder), [a plain folder](#path-2-a-plain-markdown-folder), or [Obsidian](#path-3-the-same-folder-in-obsidian). You can change your mind later: the second and third use the same files.

## What goes where

| | Event log and `roadmap.json` | Memory folder |
|---|---|---|
| Holds | What happened, and what is planned | Why, and what the next session must know |
| Written by | Commands | You and your agents |
| Format | JSON, checked by code | Markdown, checked by nobody |

**When they disagree** about the state of a task, the event log and the roadmap win: correct the card. About the reason for a decision, the memory folder wins, because the log does not hold reasons.

## The contract

A memory folder is any folder with these three kinds of Markdown file. The names are a suggestion; the roles are what matters.

| Kind | Role | Rule |
|---|---|---|
| `decisions/` | One choice per file: context, options, choice, how to undo it | Never rewritten. A new decision replaces an old one and links to it |
| `notes/` | What was learned, with its source | Edited freely. A claim without a source is marked as a guess |
| `cards/` | Handoff cards: one per piece of work that changes hands | One card per task id, updated in place |

A handoff card answers five questions: what is the goal, what is done (with evidence), what is next, what is blocked, and which files matter. A new session should be able to start from the card alone.

Do not keep in the folder: passwords, tokens, personal data, or a copy of the event log.

[`examples/memory/`](../examples/memory) has one file of each kind to copy.

## Path 1: no memory folder

Do nothing. Tasks, dependencies, checks and results are in your task file, the event log and git. When work changes hands, commit messages and pull requests carry the reasons.

This is the right choice for short projects, for one person with one harness, or when your team already records decisions elsewhere.

## Path 2: a plain Markdown folder

From your project folder, with `<turnmesh>` as the path to your clone:

```bash
cp -R <turnmesh>/examples/memory ./memory
```

Edit the three example files, commit the folder, and tell your agents about it in the file they already read (`AGENTS.md`, `CLAUDE.md` or similar):

```text
Project memory is in memory/. Before starting a task, read its card in memory/cards/.
When you stop, update the card following skills/turnmesh-memory/SKILL.md.
```

Agents that support skills can use [`skills/turnmesh-memory`](../skills/turnmesh-memory/SKILL.md) directly: copy that folder to where your tool looks for skills. For others, paste its steps into the prompt.

## Path 3: the same folder in Obsidian

Obsidian opens any folder of Markdown files, so follow path 2 and then choose *Open folder as vault* on `memory/`, or copy the folder into a vault you already have. TurnMesh needs no plugin and does not know Obsidian is there.

- Links in the examples are ordinary Markdown links, so they work in Obsidian, in an editor and on GitHub. If you prefer `[[wikilinks]]`, use them only if nobody reads the files elsewhere.
- If the vault is outside the project, give agents its full path and check that their sandbox may write there.
- If the vault is synced or shared, remember that everything agents write is shared too.

## Common problems

| What you see | Why | What to do |
|---|---|---|
| A new session ignores the memory | Nothing tells it to look | Add the lines from path 2 to the file your agent reads at the start |
| A card says "in progress" and the work is done | The last session stopped without updating it | Trust the event log or the pull request, and correct the card |
| Two cards for one task | A session created a card instead of looking for it | Keep the older one, merge the text, delete the other |
| The agent cannot write to the folder | It is outside the folder the agent may change | Move the folder into the project, or allow the path in your tool's settings |
