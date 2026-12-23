---
name: turnmesh-expert-unblock
description: Auto-destrava dúvidas técnicas, arquiteturais e de implementação disparando Expert Agents com prompts dinâmicos e pesquisa grounded no contexto do projeto (sem bloquear em perguntas ao usuário). Use sempre que surgir ambiguidade técnica em vez de perguntar ao Carlos.
---

# TurnMesh Expert Unblock

**Regra de ouro:** o usuário não é engenheiro e **não deve ser bloqueado por dúvidas técnicas**. Só escale para decisão humana em ações externas irreversíveis (`public_release`, `spend_money`, `auth_credentials`, `delete_user_data`, `legal_policy`).

## Protocolo (4 passos)

1. **Classifique a decisão** usando `shouldEscalateToHuman({ category, reversible })` (`src/expert.mjs`):
   - Se `escalate: true` (irreversível/externa) → peça confirmação curta ao usuário, **sem bloquear o restante da fila**.
   - Se `escalate: false` (técnica/reversível) → **resolva sozinho via Expert Agent**.
2. **Construa o prompt dinâmico** com `buildExpertPrompt({ project, question, contextPaths, principles, constraints })`:
   - Inclua visão original do projeto (Obsidian / manifesto / docs), arquivos relevantes e critérios de reversibilidade (menor diff, zero-dep quando possível, CI verde).
3. **Despache o especialista adequado** (respeitando `DEFAULT_CAPABILITIES` e `freeCredits`):
   - Arquitetura / código / RCA / trade-offs → `claude` (`--effort medium|high`) ou `grok --model gpt-6.3-astra`.
   - Pesquisa / benchmark / literatura / docs → subagente `research` (`gemini`).
4. **Grave a decisão e execute imediatamente:**
   - Registre `context → options → chosen → rationale → rollback` no PR/artefato/card e **siga adiante** (PR → CI verde → merge).
