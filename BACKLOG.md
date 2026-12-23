# TurnMesh Backlog (Inconsistências & Melhorias Reais)

Registrado continuamente a partir da execução real multi-harness.

## Corrigidos nesta sessão
- **TM-001 (cli-adapter):** `engine/triage.mjs` e `engine/budget.mjs` lançavam `ERR_INVALID_ARG_TYPE` em `pathToFileURL(process.argv[1])` quando importados via `node -e`. **Fix:** guard `process.argv[1] && import.meta.url === ...`.
- **TM-002 (control-plane):** `ReCoTurn/0.1.30/package.json` manteve versão `0.1.29` e omitiu `restore-from-incerta-granted.test.mjs` de `npm test`. **Fix:** versão atualizada e script corrigido em `0.1.30` e `0.1.31`.
- **TM-003 (ui-panel):** `painel/index.html` contava apenas `EPHEMERALS.length` (demo) em vez de ponteiros reais `em_curso`/`despachada`. **Fix:** renderizar nós reais orbitando o harness pai + contagem `· real`.
- **TM-004 (ui-panel):** `painel/index.html` lia `m.done`/`m.total` inexistentes em vez de calcular a partir de `m.gates`. **Fix:** `gateCounts(m)` corrigido (`67% · 12/18`).
- **TM-005 (verify / spec-runner):** `src/check-slice.mjs` criado e validado nas fatias `0.1.30`–`0.1.33`.
- **TM-006 (docs):** `README.md` e `CHANGELOG.md` consolidados em `ReCoTurn/0.1.48` (incluindo receita segura de `store.mjs`).
- **TM-008 (ui-panel):** `Comando` conectado aos eventos reais de `pointers.json` quando `SIMULATE = false`.
- **TM-010 (CS146S W4 — agent-ready repo):** `AGENTS.md` criado em `turnmesh/`.
- **TM-011 (CS146S W5 — agent-readiness score):** `src/readiness.mjs` criado e validado (`100/100` em `turnmesh`).
- **TM-012 (CS146S W7 — segurança & secret-scan):** `src/secret-scan.mjs` criado e validado (`0` achados em `turnmesh`).
- **TM-013 (ui-panel):** faixa `Próximo ciclo` / `Pausado` clicável adicionada à view `Comando` (mostra ETA de início ou bloqueio/pendência humana).
- **TM-014 (roadmap / release ETAs):** swimlane `Roadmap` expandida com marcos explícitos (`0.1.40`–`0.1.46`), itens planejados (`0.1.47`–`0.1.49`) e ETAs reais de release no GitHub (`v0.2.0` / `v0.5.0`) calculados a partir do ritmo medido da sessão.
- **TM-015 (docs / ReCoTurn):** manifesto completo em inglês baseado na sessão ReCoTurn / Oficina Viva / Ñamandu (tríade `ReCoTurn · Convene · Continuum`), 9 invariantes, 5 diagramas canônicos SVG, 6 arquétipos de caso de uso, 5 tutoriais expandidos (`T1`–`T5`), literatura e índice lateral fixo.
- **TM-007 (scheduler):** `nextWakeup(state, config, env)` implementado em `src/scheduler.mjs` com wakeup imediato (`delayMs: 0`) para tasks prontas, alinhamento exato ao menor backoff/cooldown e teto de *safety watchdog*. **Fix:** validado por `test/reactive-wakeup.test.mjs`.
- **TM-016 (docs / TurnMesh):** documentação completa em inglês com estudo comparativo público (Omnigent, Mosaic AI, LangGraph, CrewAI, OpenAI Agents SDK, AutoGen), field report com evidências reais, 3 screenshots da UI do TurnMesh, 6 tutoriais narrados com diagramas SVG e índice lateral fixo.
- **TM-017 (sdlc):** `src/sdlc.mjs` + `test/sdlc.test.mjs` adicionados para checagem de toolchain (`node`, `git`, `gh`, `python3`, `gh auth`) e readiness local de release (`clean_worktree`, `version`, `README`, `docs/index.html`, `.gitignore`).
- **TM-018 (cli):** comandos `turnmesh doctor` e `turnmesh release-check [dir]` integrados em `src/cli.mjs`.
- **TM-009 (git / gh):** `gh v2.108.0` instalado e autenticado (`crbazevedo`); ambos os repositórios públicos publicados (`crbazevedo/ReCoTurn`, `crbazevedo/turnmesh`) com GitHub Pages (`main/docs`, HTTPS forçado) ativado.
- **TM-019 (intake):** módulo opcional `src/intake.mjs` + `test/intake.test.mjs` + skills `turnmesh-intake` e `turnmesh-roadmap-replan` para qualificação desacoplada, análise causal de impacto no roadmap, risco de deadline, priority gates e propagação de ETAs.
- **TM-020 (proactive):** `shouldTriggerProactive()` + skill `turnmesh-proactive` para disparar agente de pesquisa/horizonte quando backlog e triagem estiverem vazios, em vez de ticks ociosos.

## Propostas Proativas (concluídas após aprovação)
- **PROP-01 (`concluída`):** `CHANGELOG.md` em `turnmesh` + GitHub Releases `v0.4.0` (`turnmesh`) e `v0.1.49` (`ReCoTurn`).
- **PROP-02 (`concluída`):** `bench.mjs` em `ReCoTurn` (replay 1k/10k, stale-grant rejection rate, revision fairness rate).
- **PROP-03 (`concluída`):** GitHub Actions CI (`.github/workflows/ci.yml`) em ambos os repos.

## Próximo horizonte (TurnMesh v0.5.0 — proposto pelo Claude em modo `research_only`)
- **TM-040 (`em_curso`, `S`, `P0`):** Enforçar `enabled: false` end-to-end em `router.mjs` e `recommendPreset()` (PR #10).
- **TM-041 (`proposta`, `M`, `P1`):** Outer-loop driver `turnmesh loop` persistindo `lastRunAt` via `atomic.mjs`, disparando loops vencidos e aplicando presets com histerese.
