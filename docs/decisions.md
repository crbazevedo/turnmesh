# When to use a rule, a model decision, an agent or a person

TurnMesh takes many small decisions: which task starts next, whether a review still blocks a merge, when to change coordinator. Rules take almost all of them today. Rules are fast, free and repeatable, but they see only the fields we thought of. A small model can weigh context a rule cannot, in one short call. It can also be wrong with confidence.

This page says which to use, how a model decision earns trust, and how it becomes a rule again. **Status:** a proposal. No command here calls a model yet, and the thresholds are starting points to be tested, not results.

## The four options

| Use | When | Example here |
|---|---|---|
| **Rule** | The answer follows from known fields, or a wrong answer is costly | A merge needs green checks (`src/land-gate.mjs`) |
| **Model decision** | The answer is one of a few known options, it depends on meaning or context, it comes up often, and we can check it later | Does this review still report a blocking defect? |
| **Agent** | The answer has to be found or built: reading code, running it, writing | Review this change |
| **Person** | It cannot be undone, spends money, publishes, or changes the goal | Publish a release (`src/expert.mjs`) |

Ask in this order, and stop at the first yes:

1. Is it irreversible, external or a change of goal? **Person.**
2. Do known fields decide it? **Rule.**
3. Is it more than a choice from a fixed list, a yes or no, or a score? **Agent.**
4. Can we learn within days whether the answer was good? If not, **rule**: a model we cannot check cannot earn trust.
5. Otherwise, a **model decision**, starting in shadow.

## The pattern: rules outside, a decision inside

```mermaid
flowchart LR
  F["Facts"] --> G{"Rule decides?"}
  G -- yes --> A["Act"]
  G -- "no, it needs judgment" --> Q["One typed question"]
  Q -- "sure enough" --> V{"Limits still allow it?"}
  Q -- "unsure, late or down" --> D["Default rule"]
  V -- yes --> A
  V -- no --> D
  A --> R["Record, then check the outcome"]
  D --> R
```

- **Rules run first and last.** The model may only choose among options the rules already allow. It can hold a merge back, never let one through.
- **Unsure is an answer.** Below the threshold, the default rule decides.
- **The workflow never waits for a model.** A timeout, a spending limit or a missing key all lead to the default rule.
- **A question is data with a version.** Changing its words, options or threshold makes a new version, which starts in shadow again.

## How a decision earns trust

| Stage | What the answer does | To move up |
|---|---|---|
| **Shadow** | Nothing. It is recorded beside the rule's answer | At least 50 cases with known outcomes, and better than the rule on the measure written down before the trial |
| **Advice** | Shown to the agent or person who decides | At least 50 more cases, and no harmful error on cases kept out of tuning |
| **Act, with limits** | Taken when sure enough and allowed by the rules; every action can be undone | Stable answers for the same kind of case |
| **Rule** | The model is no longer asked, except for a small sample | |

It goes back to shadow when the question or model changes, when a harmful error appears, or when agreement with known outcomes drops below what justified the last step.

**Disagreement is not success or failure.** A model that always agrees with the rule adds nothing. The cases where they differ are the ones to look at, and only the outcome says who was right.

### From decision to rule

If recorded answers follow from a few fields, write those fields as a rule, test it on the recorded cases, and stop asking. This is cheaper, faster and easier to explain. Keep asking about a small sample to notice when the rule grows old.

## What to measure

- **Harmful errors** separately from harmless ones. A missed blocker and a needless delay do not cost the same.
- **Whether it beats something trivial**, such as always picking the oldest task.
- **Calibration:** of the answers given at 80%, about 80% should be right. Set thresholds from our own cases.
- **How often it is unsure**, how long it takes and what it costs. Estimated cost comes from the tokens the provider reports; without them it is `unmeasured`.

## TurnMesh's decisions today

| Decision | Today | Verdict |
|---|---|---|
| May this change land? (`landGate`) | Rule | Stays a rule. It is the last check |
| Is quota about to run out? (`forecastOutage`) | Rule | The hard limit stays a rule. Trial: is it wise to hand over earlier? |
| Is the coordinator the one it says it is? (`assertLease`) | Rule | Stays a rule: a wrong answer means two coordinators |
| Which ready task starts next? (`evaluateLoopPolicy`) | Rule: order in the queue | First trial: common, reversible, and context matters |
| Which harness takes it? (`planMultiHarnessDispatch`) | Rule | Stays a rule until there are enough outcomes per harness to learn from |
| Does a review still block? (`parseReview`) | Rule on the reviewer's fixed format | Second trial, for reviews that do not follow the format. It may only block |
| Why did a task fail? (`classifyFailure`) | Rule: text patterns | Candidate, only when no pattern matches |
| Is a review finding real? (`triageReview`) | Agent, by reproducing it | Stays with an agent: it needs evidence, not an opinion |
| Release, spending, breaking change | Person | Stays with a person |

## What others found, and what we take from it

The abstracts were read, not the full experiments, so treat numbers as the authors' claims.

- **Cascades.** [FrugalGPT](https://arxiv.org/abs/2305.05176) tries cheaper models first and moves up when needed. We take the order (rule, small model, agent, person), not its savings, which come from other tasks.
- **Letting the small model abstain.** [Early abstention](https://arxiv.org/abs/2502.09054) lowered cost and errors on six benchmarks. We take "unsure" as a normal answer.
- **A person as the last step.** [Cascaded human-AI decisions](https://arxiv.org/abs/2506.11887) separates "ask a stronger model" from "ask a person". So do we.
- **A model's verdict is not proof.** [LLM-as-a-Judge Is Not an Oracle](https://arxiv.org/abs/2609.02246) reports eleven ways the signal failed in production, and lets fixed checks overrule the judge. This is why rules run last.
- **Models tend to recommend action.** In [one study of student advice](https://arxiv.org/abs/2606.29280), a general model advised action far more often than hindsight justified. So every question about acting includes "do nothing" as an option.
- **Easy ways to fool yourself.** [Evaluating escalation signals](https://arxiv.org/abs/2610.07354) found a strong-looking result that a trivial rule matched. This is why each trial needs a trivial rival.
- **Which decisions suit a fast model.** [System1-Arena](https://arxiv.org/abs/2610.21244) found the largest fast models accurate and well calibrated on single decisions, and small ones rarely successful when steering long tasks alone. We use them for single questions only.

The first provider we plan to try is the [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions), which returns a probability, a choice or a score. Its guide says to set thresholds from your own labeled examples and by the cost of each kind of error. Nothing in this framework depends on that provider.

## Before you add a question

Write these down first. If one is missing, use a rule.

1. The options, including "do nothing" or "none of these".
2. The rule that answers when the model does not.
3. What a wrong answer costs, in each direction.
4. How, and by when, we will know who was right.
5. The measure and the trivial rival it has to beat.
6. What is sent to the provider. Never credentials, personal data or private code.
