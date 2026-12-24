---
name: turnmesh-expert-unblock
description: Unblocks itself on technical, architectural and implementation questions by dispatching Expert Agents with dynamic prompts and research grounded in the project context (without stalling on questions to the user). Use whenever technical ambiguity comes up, instead of asking the user.
---

# TurnMesh Expert Unblock

**Golden rule:** the user is not an engineer and **must not be blocked by technical questions**. Only escalate to a human decision for irreversible external actions (`public_release`, `spend_money`, `auth_credentials`, `delete_user_data`, `legal_policy`).

## Protocol (4 steps)

1. **Classify the decision** using `shouldEscalateToHuman({ category, reversible })` (`src/expert.mjs`):
   - If `escalate: true` (irreversible/external) → ask the user for a short confirmation, **without blocking the rest of the queue**.
   - If `escalate: false` (technical/reversible) → **resolve it yourself through an Expert Agent**.
2. **Build the dynamic prompt** with `buildExpertPrompt({ project, question, contextPaths, principles, constraints })`:
   - Include the project's original vision (Obsidian / manifesto / docs), relevant files and reversibility criteria (smallest diff, zero-dep when possible, green CI).
3. **Dispatch the right specialist** (respecting `DEFAULT_CAPABILITIES` and `freeCredits`):
   - Architecture / code / RCA / trade-offs → `claude` (`--effort medium|high`) or `grok --model gpt-6.3-astra`.
   - Research / benchmark / literature / docs → `research` subagent (`gemini`).
4. **Record the decision and act on it immediately:**
   - Record `context → options → chosen → rationale → rollback` in the PR/artifact/card and **move on** (PR → green CI → merge).
