# TurnMesh Backlog (Inconsistências & Melhorias Reais)

Registrado continuamente a partir da execução real multi-harness.

## Corrigidos nesta sessão
- **TM-001 (cli-adapter):** `engine/triage.mjs` e `engine/budget.mjs` lançavam `ERR_INVALID_ARG_TYPE` em `pathToFileURL(process.argv[1])` quando importados via `node -e`. **Fix:** guard `process.argv[1] && import.meta.url === ...`.
- **TM-002 (control-plane):** `ReCoTurn/0.1.30/package.json` manteve versão `0.1.29` e omitiu `restore-from-incerta-granted.test.mjs` de `npm test`. **Fix:** versão atualizada e script corrigido em `0.1.30` e `0.1.31`.
- **TM-003 (ui-panel):** `painel/index.html` contava apenas `EPHEMERALS.length` (demo) em vez de ponteiros reais `em_curso`/`despachada`. **Fix:** renderizar nós reais orbitando o harness pai + contagem `· real`.
- **TM-004 (ui-panel):** `painel/index.html` lia `m.done`/`m.total` inexistentes em vez de calcular a partir de `m.gates`. **Fix:** `gateCounts(m)` corrigido (`67% · 12/18`).
- **TM-005 (verify / spec-runner):** `src/check-slice.mjs` criado e validado nas fatias `0.1.30`–`0.1.33`.
- **TM-008 (ui-panel):** `Comando` conectado aos eventos reais de `pointers.json` quando `SIMULATE = false`.
- **TM-010 (CS146S W4 — agent-ready repo):** `AGENTS.md` criado em `turnmesh/`.
- **TM-013 (ui-panel):** faixa `Próximo ciclo` / `Pausado` clicável adicionada à view `Comando` (mostra ETA de início ou bloqueio/pendência humana).

## Abertos (próximos alvos)
- **TM-006 (docs):** atualizar cabeçalhos `README.md` de `ReCoTurn/0.1.30+` para refletir cada fatia fechada.
- **TM-007 (scheduler):** evoluir wakeups puramente reativos (fim de worker → próximo `planTick` imediato) com cron apenas como *safety watchdog*.
- **TM-009 (git / gh):** inicializar git local em `ReCoTurn/0.1.1` (ou versão canônica escolhida) e autenticar `gh` CLI para fechar os 2 gates restantes de `Engine de entrega`.
- **TM-011 (CS146S W5 — agent-readiness score):** adicionar auditoria rápida automática do repositório (lint/test/docs/config).
- **TM-012 (CS146S W7 — segurança & secret-scan):** criar check CLI pré-commit/pré-publicação varrendo tokens, emails e paths absolutos pessoais antes de tornar `turnmesh` público.
