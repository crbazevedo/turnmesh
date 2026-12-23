---
name: turnmesh-decompose
description: Refina, estuda e quebra features/épicos complexos (ou propostas grandes de research) em user stories menores (S/M), paralelizáveis, com workstreams, dependências DAG e propagação direta no roadmap.json e BACKLOG.md derivado. Use sempre que um pedido tiver múltiplos componentes ou esforço L.
---

# TurnMesh Story Decomposition (`turnmesh-decompose`)

**Diferença importante:**
- `src/chunker.mjs` fatia **tasks em execução** quando a cota está apertada (`L → S/M` por pressão de tokens).
- `src/decompose.mjs` (`turnmesh-decompose`) quebra **features/épicos complexos** em **user stories menores (`S`/`M`)** com **workstreams, dependências e ondas paralelas** no `roadmap.json`.

## Protocolo (5 passos)

1. **Estude o escopo real antes de quebrar:** leia os arquivos/specs afetados; se houver ambiguidade técnica, use `turnmesh-expert-unblock` (não bloqueie em perguntas ao Carlos).
2. **Defina fatias verticais `S`/`M` (evite `L`):** cada story precisa ser testável, reversível e idealmente entregável em um único PR.
3. **Maximize paralelismo topológico e conceitual:**
   - Separe stories independentes em **workstreams temáticas** (`paralelismo conceitual`).
   - Evite dependências desnecessárias (`dependsOn` só quando houver bloqueio lógico real) para alargar as ondas `W0, W1, W2…` (`paralelismo topológico`).
4. **Atribua harnesses respeitando capacidades e `freeCredits`:**
   - Código/CLI → `antigravity`, `claude`, `grok --model gpt-6.3-astra` (créditos promo para `L/review`).
   - Pesquisa/eval/docs review → `gemini` (não-código/não-CLI).
5. **Valide e propague no `roadmap.json`:** execute `applyDecompositionToRoadmap()` (`src/decompose.mjs`), rode `turnmesh roadmap validate` e regenere `BACKLOG.md` via `turnmesh roadmap export-md`.
