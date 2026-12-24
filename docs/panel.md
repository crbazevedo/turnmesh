# The panel

A local page that shows the work as it happens: who coordinates, what each tool is doing, the roadmap, the outer loops and the measured numbers.

```bash
node src/cli.mjs panel --sample
```

Run it from the TurnMesh clone. It opens an invented project, labeled **Sample data**, at `http://127.0.0.1:8770/`. For your own work, pass a state folder. From your project, with the clone next to it, `node ../turnmesh/src/cli.mjs coordinate .turnmesh <action>` writes to that folder. Here it is `.turnmesh`; change it to yours:

```bash
node ../turnmesh/src/cli.mjs panel .turnmesh --roadmap roadmap.json
```

Add `--rituals <folder>` if your project keeps retros and plannings.

It reads the folder and changes nothing in it, except `settings.json` when you pick a usage mode. It answers only on this computer.

## Files it reads

`coordinate` writes only `events.jsonl` and `pointers.json`. Without the others, the page says "not measured" or leaves the number out.

| File in the state folder | What it gives |
|---|---|
| `events.jsonl`, `pointers.json` | Tasks, their history and the outer loops |
| `last-availability.json` | Who coordinates, and each tool: `available`, `until`, `capacity`, `start` |
| `last-handoff.json` | The progress of a coordinator handoff |
| `settings.json` | The usage mode |
| `quota-samples.jsonl` | Quota readings: `{"harness","window","usedPct","at"}`, `at` in milliseconds. After 15 minutes a reading is no longer shown as current |
| `gh-history.json` | Pull requests and CI, from `node ../turnmesh/src/cli.mjs gh-history .turnmesh/gh-history.json owner/name`, run in your project |
| `backlog-samples.jsonl` | How full the ready queue was: `{"at","ready":{"project":2}}` |
| `decisions.jsonl` | Quick questions asked of a model, and their cost |
