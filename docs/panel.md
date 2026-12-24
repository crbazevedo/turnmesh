# The panel

A local page that shows the work as it happens: who coordinates, what each tool is doing, the roadmap, the outer loops and the measured numbers.

```bash
node src/cli.mjs panel --sample
```

This opens an invented project, labeled **Sample data**, at `http://127.0.0.1:8770/`. For your own work, pass the state folder that `turnmesh coordinate` writes to:

```bash
node src/cli.mjs panel <state-dir> --roadmap roadmap.json --rituals rituals
```

It reads the folder and changes nothing in it, except `settings.json` when you pick a usage mode. It answers only on this computer.

## Files it reads

Only the first two are written by `turnmesh coordinate`. Without the others, the page says "not measured" or leaves the number out.

| File in the state folder | What it gives |
|---|---|
| `events.jsonl`, `pointers.json` | Tasks, their history and the outer loops |
| `last-availability.json` | Who coordinates, and each tool: `available`, `until`, `capacity`, `start` |
| `last-handoff.json` | The progress of a coordinator handoff |
| `settings.json` | The usage mode |
| `quota-samples.jsonl` | Quota readings: `{"harness","window","usedPct","at"}`, `at` in milliseconds. After 15 minutes a reading is no longer shown as current |
| `gh-history.json` | Pull requests and CI, from `turnmesh gh-history` |
| `backlog-samples.jsonl` | How full the ready queue was: `{"at","ready":{"project":2}}` |
| `decisions.jsonl` | Quick questions asked of a model, and their cost |
