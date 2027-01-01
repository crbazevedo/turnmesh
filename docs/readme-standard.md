# README Standard for TurnMesh-Class Agentic OSS Repos

A repository `README.md` is a **60-second product entry point**, not a changelog or reference manual. Hard cap: **120 lines**. Everything longer lives in `docs/`.

## Section Order (8 sections max)
1. **Title, badges, one-liner** — what it does and for whom (at most one adjective).
2. **Why** — the problem in 1–2 sentences, then 3 concrete outcome bullets.
3. **Demo** — a GIF/screenshot or ~10 lines of real CLI output.
4. **Quickstart** — prerequisites, install, first success in **4 commands or fewer**.
5. **How it works** — one compact diagram and ~5 core terms.
6. **Harness support** — table of harness, role, and telemetry (`measured` vs. `unmeasured`).
7. **Status & limits** — maturity, known gaps, what runs unattended, and where human gates apply.
8. **Docs, contributing, license** — links only.

## 3 Hard Quality Rules (CI-enforceable)
1. **Nothing internal or perishable** — no ticket IDs (`TM-xxx`), hand-typed test counts, version ranges, or magic tuning constants (`-0.12`). Let the CI badge and `CHANGELOG.md` carry volatile numbers.
2. **Every command runs** — Quickstart commands must succeed from a clean clone.
3. **Every claim has proof** — link each capability to a demo, test, or doc, and explicitly label unmeasured or experimental items.

## What Stays in `docs/` (not `README.md`)
- Full directory layout trees → `docs/architecture.md`
- Command syntax comes from `node src/cli.mjs --help`. The [site](index.html) gives an overview. The [guide index](README.md) links usage, reference and dated evidence.
- Release history and version narratives → `CHANGELOG.md`
- Retrospectives and process logs → `RETROS.md`
