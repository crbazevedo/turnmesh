---
name: turnmesh-qa
description: Executa QA e testes de usabilidade em staging (Playwright-first por ser determinístico e mais barato que CUA), com cenários, critérios de aceite, coleta de evidências e abertura automática de issues no GitHub e cards de bug no TurnMesh.
---

# TurnMesh QA & Usability (`turnmesh-qa`)

**Política padrão:** prefira **Playwright** para testes de UI/usabilidade em staging (mais barato, reproduzível, com traces/screenshots). O suporte futuro a CUA multi-harness (Antigravity, Cursor, Claude, Codex, OpenAI Skydive) está rastreado na issue #45.

## Protocolo (5 passos)

1. **Verifique o ambiente de staging:** confirme URL local/staging (`http://127.0.0.1:8770/`, replay harness ou app alvo), dados sintéticos e isolamento de produção.
2. **Defina cenários & critérios de aceite:** cada cenário descreve *pré-condição → passos → resultado esperado → métrica pass/fail*.
3. **Execute via Playwright (ou CLI test runner)** coletando evidências (screenshot, console errors, trace, status HTTP).
4. **Falhou? Registre o bug como *first-class*:**
   - Use `createBugReport()` (`src/intake.mjs`) com `severity` (`sev0`–`sev3`), `reproSteps`, `expected`, `actual` e `evidence`.
   - Abra GitHub Issue com `gh issue create --label bug` e adicione a story `kind: "bug"` em `roadmap.json`.
   - Se `sev0`/`sev1`, escale imediatamente na onda `W0` usando `assessRoadmapImpact()`.
5. **Passou? Atualize `story.execution`** com evidências verificáveis e feche o card.
