# Scheduling parity — baseline characterization (TMR-189)

## Current interpretation

The table below records the original TMR-189 cut. Keep it as historical
evidence. TMR-320 now refuses known-unavailable participants and treats
the declared role list as a hard limit. Both policies refuse the old
Claude image fallback and unknown-kind cases in that replay. The master
protocol now preserves individual pauses without a named exclusion.
See [the participant checks](../specs/TMR-320.md). Shared reserves and
quota freshness still belong to #246. #319 measures a separate simulation.

## Original observations

Baseline `fcbf318dafece23c08e26e11c2d5b8c188642e8d`; spec/test commit `5a86db1f2e5a7b6023d7475f33895daaa4f7e3af`.
Run `node --test test/scheduling-parity.test.mjs` from a checkout. 34 matrix rows and six boundary tests, 40 cases total; no real provider, credentials, paid resources or coordinator state.
Preliminary execution: 40/40 assertions passed in a V8 isolate using pinned module bodies, explicit import bindings and a simple assertion shim; unused I/O dependencies throw. This is not a Node ESM checkout or repository CI. See the PR receipt for exact-head Node 22 CI. No runtime fix is proposed here.

## Method (C1)

One synthetic snapshot supplies task kind/effort/author, ordered roster, enabled/available, capacity, current load, known or unknown headroom, observation time and optional outside reviewers. `contexts` maps it to the real input shapes. `observe` independently measures eligibility (finite router score, actual singleton dispatch with no outside candidate), then runs full selection. An external selection is distinct from internal eligibility. No arithmetic comparison of unlike score units. The fixture's percentages are deliberately synthetic; estimated used percentage and headroom are complementary in the fixture only, not necessarily in production.

Use the matrix names in `test/scheduling-parity.test.mjs` as executable minimal reproducers. Each row is independent; reverse the harness order in the tie test. Cases assert eligible sets, selected harness, external flag, and dispatcher independence flag. Router does not emit an independence flag. `planTick`, `planSlots`, `usableSlots` and dry `planRun` are additional checks on caller boundaries, not substitutes for the raw comparison.

## Results (C2)

Legend: A antigravity, C claude, G grok, Ge gemini, M muse, X codex, E external fixture, — none. R/D = raw router/dispatch; eligible sets exclude E.

| Matrix case | R eligible → pick | D eligible → pick | Interpretation |
| --- | --- | --- | --- |
| disabled / full / zero-capacity / disabled-codex | — | — | Agreement: hard exclusion. |
| explicit-enabled-codex | X → X | X → X | Both explicit raw configurations can include X; default dispatcher disables it. |
| unknown-S / unknown-M | C → C | C → C | Agreement: no known outage; unknown not zero. |
| unknown-L | — | C → C | Policy difference: router unknown budget defaults to M; raw dispatcher does not apply chunk policy. |
| known-unavailable (unknown headroom) | — | C → C | Hard eligibility contradiction for the same availability observation. |
| exhausted / reserve-8 / reserve-9 / router-stop-10 | — | C → C | Raw dispatch uses numeric headroom as score, not a hard exclusion. |
| router-open-11 (S) | C → C | C → C | Both open here. |
| chunk-S-not-M (25% left) | — | C → C | Different effort-admission thresholds, not evidence of actual quota use. |
| gemini-code / muse-code | — | — | Agreement. |
| muse-email | M → M | M → M | Agreement. |
| gemini-review | Ge → Ge | — | Explicitly different role policy. |
| claude-image-fallback / grok-audit | — | C → C / G → G | Intentional dispatch fallback/audit role; lacks a shared capability mapping. |
| unsupported-kind | — | C → C | Generic dispatch fallback accepts a task whose kind the router rejects; capability not proven. |
| promo-L / promo-L-override | G → G | — / G → G | Distinct promo policy; override explicit. |
| review-author-preference | C,A → C | C,A → A | Router affinity versus dispatcher review preference. No independence guarantee in router. |
| review-self-only | C → C | C → C | Dispatcher reports independentReview=false; never an independent approval. |
| review-exhausted-independent | C → C | C,A → A | Hard eligibility contradiction defeats real reviewer availability. |
| review-unknown-no-pressure (opt-in) | A → A | A → A | Unknown is not pressure; no outside fallback. |
| review-reserve-24 / review-reserve-25 (opt-in) | A → A | A → E / A → A | Intentional outside review policy: below 25% only. |
| review-exhausted-opt-in | — | A → E | Outside fallback can avoid the exhausted choice; does not fix internal eligibility. |
| review-disabled-full-fallback | — | — → E | Correct opt-in external fallback with no internal slot. |
| review-outside-limit | — | A → A | Daily cap prevents E; raw dispatcher can fall back to exhausted A. |
| ranking-affinity-vs-promo | G,C → C | G,C → G | Different preference with identical eligibility; not a contradiction. |

### Caller controls and caveats

- Fixed ordered tie is repeatable; reversing equal-score A,C reverses both picks (first wins, strict greater-than in both selectors). This is order dependence, not randomness. No canonical order invariant is currently established.
- The raw dispatcher ignores available=false, and zero headroom is a finite score adjustment; `slots.mjs:usableSlots` does reject known unavailability and headroom <=8, and refuses unknown headroom when a harness bills past plan. `planSlots` applies that filter. Router budget policy stops at >=90% estimated use (<=10% left). At 9% and 10% left, the slot gate still allows S while router rejects it; at 11% both allow S. Do not claim the managed slot loop selects exhausted harnesses from these raw cases.
- `dispatch-policy.mjs:outsideReviewer` reserves main reviewer capacity by treating <25% left as pressure when an opt-in outside reviewer is available. Unknown is not pressure; a finite daily cap is honored across a batch. At exactly 25% it stays internal. With no available outside reviewer the raw dispatcher can still select an exhausted independent reviewer. The 25% preference is not the 8% hard slot reserve.
- Both raw APIs ignore the fixture's observation age (unsupported metadata); fresh and stale numeric/unknown readings produce the same output. `deriveDispatchState` separately drops stale active load while preserving assigned IDs and warns; missing task timestamp still counts as load. Neither result proves that a live quota feed is stale or that a real active task stopped.
- `run.mjs:planRun` accepts an explicitly configured codex and validates S/M/L; XL and authorHarness are not supported input fields (XL is invalid effort). Its OPEN budget is unmeasured and L, unlike `evaluateHarnessBudget` for unknown samples (M). `scheduler.mjs:planTick` consumes the router result. Standalone run is not the managed fleet (#217). `dispatch-plan` supports different task aliases, author metadata and batch roles. Do not infer that all raw synthetic shapes are accepted by both CLIs.
- The dispatcher comment describes codex exclusion, but its implementation permits explicit enablement; the master protocol forbids codex for managed delegation. The standalone explicit roster is not itself a violation. A managed entrypoint must enforce its own roster policy; characterize authority separately.
- No provider adapter, external review request or actual run was invoked. No throughput/latency/cost or quality ranking follows from these observations.

## Proposed compatibility contract v1 (C3; not accepted policy)

1. Declare mode (standalone or managed), policy/version, normalized kind/effort, roster/capability evidence, enabled, usable availability, capacity/load, quota source/status/time and review author when applicable. Unknown, unavailable and exhausted are distinct; expired readings have an explicit freshness disposition, not an invented zero or fresh value. Preserve standalone public inputs and managed authority. Missing evidence must be visible.
2. For a common mode, capability declaration and resource policy, compute one hard eligible set *before* ranking. Reject disabled, unavailable, exhausted, full and unproven capability; apply an explicitly chosen reserve/effort rule consistently for that mode, including paid-overage guard. Preserve caller-specific roster limits. Do not silently collapse the current 8/10/25 thresholds into one number: 8 and 10 are hard-policy choices, 25 is an outside-review preference. Unknown L behavior and promo overrides require an explicit policy choice, not guessed parity.
3. Maintain separate ranking functions if useful. They may choose different eligible harnesses for home, empirical stats, role, fairness or promo goals. Specify ordered input as the tie-break (or adopt a stable key with explicit compatibility review); record the roster order and selection. No equality of unlike scores is required.
4. For a managed review, require author identity, filter eligibility first, then prefer eligible independent reviewers; apply opt-in external fallback and budgets. A self/missing-author choice must be held or explicitly marked non-independent, never an approval. Distinct harness is only a planner signal; independent outcome uses the repository's vendor rule. No outside call without configured authority.
5. Emit a reason-coded receipt of candidates/rejections, actual choice, ranking policy, observation validity, resource policy and review metadata; leave #211 as the provenance producer and #193 as the preregistered efficacy evaluation. A shared fixture can verify set equality for a shared mode and explain permitted ranking differences; preserve existing standalone semantics and authority work in #217.

## Bounded follow-up proposals (not opened, not admitted)

| Proposed slice | Demonstrated evidence | Acceptance / scope sketch |
| --- | --- | --- |
| P1 — common hard resource predicate (M) | known-unavailable, exhausted, reserve-9/10, chunk-S-not-M, slot boundary | Explicit mode-specific quota/effort policy; both raw adapters respect same hard exclusions under identical policy; tests for reset, 8/10 boundaries, unknown/paid and missing measurements. Limit to router/dispatch/slots/budget integration; split if over contract budget. |
| P2 — explicit task capability and managed roster mapping (S/M) | unsupported-kind, claude-image-fallback, grok-audit, gemini-review, explicit-enabled-codex | Normalize documented aliases with a typed capability mapping; unsupported/unproven kinds held; preserve intentional role differences and explicit standalone roster; managed codex disabled. No blanket identical fleet. |
| P3 — managed independent review after eligibility (M; depends on P1/P2) | review-exhausted-independent, review-outside-limit, review-author-preference, review-self-only | In eligible set prefer independent candidate, honor opt-in external limits/25% policy; no independent candidate yields explicit hold or non-independent status; no calls. Preserve TM-212 and outcome schema. |

Freshness/provenance observations feed existing #211, efficacy #193, authority #217; no duplicated stories or new runtime work. Ranking and tie differences alone do not justify a fix. Proposals have no new ID, status or live authority. Owner/reviewer decides whether to refine each after reviewing this evidence.

## Limitations

Raw-policy input adaptation is synthetic, not a claim of production data normalization. No exhaustiveness, real provider usage, live quota, safety or performance claim. Local clone/doctor and live state/triage unavailable; full repository gates must be read from CI, and the independent review and reconciliation must occur before any landing. Canonical roadmap and BACKLOG untouched. Rollback: abandon draft.
