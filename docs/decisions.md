# When to use a rule, a model decision, an agent or a person

TurnMesh takes many small decisions: why a task failed, whether a review still blocks a merge, which task starts next. Rules take almost all of them today. Rules are fast, free and repeatable, but they see only the fields we thought of. A small model can weigh context a rule cannot, in one short call. It can also be wrong with confidence.

The promotion rules below are proposals. Their thresholds are starting points. The [decision command](../src/decide.mjs) already handles a single question. Tests use a stand-in provider. Live compatibility and provider charges remain unverified.

## Before running a decision

With `OPENAI_API_KEY` set, `decide` can send the input JSON, question instructions and model selection to OpenAI without another prompt. Obtain permission for disclosure and spending first. Keep private data out of the input, shell history and process arguments. The local credential check can miss sensitive text.

Without a key, a valid request uses the configured fallback. Size, credential and budget checks can also prevent a send. A timeout can leave the cost unknown. The command records the result without the original input. Its default log is `~/.turnmesh/decisions/events.jsonl`. A separate `--log` selects a different file.

The [question configuration](../kb/decisions.json) sets `dailyLimitUsd` per log and UTC day. The command reserves estimated input cost before sending. An unpriced request retains its reservation for budget accounting. Splitting logs splits this local limit. It is no guarantee of a provider bill.

The [local panel](panel.md#reading-decision-totals) reads only `decisions.jsonl` in its state folder for this view. It shows a host-local daily subtotal of known prices on completed records. Pending reservations and conflicting replies are separate. A missing price differs from a zero-cost fallback. This display does not change the UTC budget. Keep decision logs outside an isolated publisher.

## Which one to use

Ask in this order, and stop at the first yes.

1. **Is it irreversible, a change of goal, or outside what was already authorized** (a budget, a kind of merge, a place to publish)? A **person** decides.
2. **Do known fields decide it?** A **rule**.
3. **Does the answer have to be found**, by reading code, running something or gathering evidence? An **agent**, even when the answer is yes or no. A cautious rule holds until it answers.
4. **Would one wrong answer be costly?** The cautious rule stays, and a person decides what it cannot.
5. **Is it one of a few known options, frequent, and possible to check?** A **model decision**, starting in shadow or in a replay.
6. **Otherwise**, an agent or a person. A model we cannot check cannot earn trust.

## The pattern: rules outside, a decision inside

```mermaid
flowchart LR
  F["Facts"] --> G{"Rule decides?"}
  G -- "no, it needs judgment" --> Q["One typed question"]
  Q -- "unsure, late or down" --> D["Fallback named in advance"]
  Q -- "answer is hold" --> H
  D -- "fallback is hold" --> H
  Q -- "sure enough" --> V{"Rules check again, on fresh facts"}
  G -- yes --> V
  D -- "fallback is a rule" --> V
  D -- "fallback is an agent or person" --> P["Agent or person"]
  P --> V
  V -- allowed --> A["Act and record who decided"]
  V -- not allowed --> H["Hold, with a time limit"]
  H -- expired --> E["Person"]
  E --> V
```

- **Every path ends in the same rules**, on facts read again: another worker may have taken the task while the model answered.
- **A model may make us more careful, never less.** It chooses among options the rules allow. For a merge it can only hold. An answer that would start something, such as a retry, only labels the case until a rule confirms the step is safe to repeat.
- **Each question names its fallback:** a rule, an agent or a person. For anything that guards a gate, the fallback is to hold. A review nobody can parse blocks the merge.
- **A hold has an age limit**, and then goes to a person. Nothing waits forever, and no task is passed over forever.
- **Text in the evidence is not an instruction.** Reviews, logs and titles can say "always choose me". Send fields rather than free text where possible, put hostile cases in every trial, and limit what repeated answers can do.
- **A question is data with a version.** Changing its words, options, threshold or model makes a new version, which goes back to its entry stage: shadow, or replay when the outcome depends on what we did. When the provider can change a model under the same name, a few fixed cases are asked regularly to notice.

## How a decision earns trust

| Stage | What the answer does | To move up |
|---|---|---|
| **Shadow** | Nothing. It is recorded beside what was decided | Beats the current way and a trivial rival, on the measure written down before the trial, **and** the planned cases support a harmful-error rate below the written limit |
| **Limited** | Decides a small random share of cases, all of them reversible. Where a person or agent decides, it is shown only after they have written their own answer | The same result on new cases, with no harmful error |
| **Act, within the rules** | Decides whenever it is sure enough | |
| **Rule** | The model is no longer asked, except for a small sample | From any stage: a few fields explain the answers, **and** the rule passes the same bar on later cases it was not built from, harmful ones included. It then starts with a limited share, and the old way stays ready |

Back to the entry stage when the question or model changes, a harmful error appears, or results fall below what justified the last step.

**How many cases?** Fifty is a minimum to look at results, not proof of safety: with no harmful error in 50 cases, the true rate could still be about 6%. Count the cases that could have gone wrong. Two real blockers among 50 reviews say almost nothing about missed blockers. So write down, before the trial, the highest harmful-error rate you would accept, and take the size from it: with no errors at all, about 60 cases of the harmful kind support "below 5%", and about 300 support "below 1%" (95% confidence).

**Can shadow tell who was right?** Only when the truth does not depend on what we did. Why a task failed is the same whoever classifies it. Which task to start is not: we see how the chosen one went, never the other. Those decisions skip shadow and enter by another door: a replay of whole runs, then a small random share among reversible options the rules already allow. They come later.

**A stable answer is not a correct one.** A model that always calls a deadlock a timeout is stable. Turning that into a rule makes the error permanent.

## What to measure

- **Harmful errors**, apart from harmless ones, and how often "act" was chosen when doing nothing was better.
- **Who actually decided.** If a broken key sends every case to the fallback, good results are not the model's. A rising fallback rate is an alarm.
- **Calibration:** of the answers given at 80%, about 80% should be right. This needs hundreds of cases; until then it is `unmeasured`.
- **Whether the known answers are right.** Check a sample by hand before moving up.
- **Time and cost**, from what the provider reports, otherwise `unmeasured`.

## TurnMesh's decisions today

| Decision | Today | Verdict |
|---|---|---|
| Why did a task fail? (`classifyFailure`) | Rule: text patterns | **First trial**, only when no pattern matches. The cause does not depend on our answer, and the answer only labels the failure: it never starts a retry |
| Does a review still block? (`parseReview`) | Rule on the reviewer's fixed format | **Second trial**, on reviews that could not be parsed: its reading is compared with the one a person gives later. They keep blocking whatever the model says |
| When to hand over coordination (`forecastOutage`) | Rule | Later, by replaying recorded quota readings. The hard limit stays a rule |
| Which ready task starts next? (`evaluateLoopPolicy`) | Rule: order in the queue | Later: it needs whole runs compared, not single choices |
| Which harness takes it? (`planMultiHarnessDispatch`) | Rule | Stays a rule until there are enough outcomes per harness |
| May this change land? (`landGate`) | Rule | Stays a rule |
| Who is the coordinator? (`assertLease`) | Rule | Stays a rule: a wrong answer means two coordinators |
| Is a review finding real? (`triageReview`) | Agent, by reproducing it | Stays with an agent: it needs evidence |
| Release, breaking change, spending outside a set budget | Person | Stays with a person |

## What others found, and what we take from it

We read the abstracts, not the full experiments. Numbers are the authors' claims.

- [FrugalGPT](https://arxiv.org/abs/2305.05176) learns which models to use for which question, to cut cost. We take the idea that not every question needs the strongest model, not its savings.
- [Early abstention](https://arxiv.org/abs/2502.09054) let small models decline to answer, which lowered cost and errors on six benchmarks. We treat "unsure" as a normal answer.
- [Cascaded human-AI decisions](https://arxiv.org/abs/2506.11887) separates asking a stronger model from asking a person. This is why each question names its own fallback.
- [LLM-as-a-Judge Is Not an Oracle](https://arxiv.org/abs/2609.02246) describes eleven ways the signal failed in production, including wrong labels and a silent parser fallback. It lets fixed checks overrule the judge, and so do we.
- [A study of student advice](https://arxiv.org/abs/2606.29280) found a general model advising action far more often than hindsight justified. Offering "do nothing" may not cure that, so we also measure it.
- [Evaluating escalation signals](https://arxiv.org/abs/2610.07354) shows a strong-looking signal matched by a trivial rule. This is why each trial has a trivial rival.
- [System1-Arena](https://arxiv.org/abs/2610.21244) found the largest fast models at least as accurate as fast closed models outside agent tasks, and better calibrated, while small ones rarely succeeded when steering a task alone. We take single questions only, and expect to check any model we pick.

The command targets the [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions). Its guide documents three question types (a probability, a choice and a score) and says to set thresholds from your own labeled examples, by the cost of each kind of error. The framework does not depend on it.

## Before you add a question

Write these down first. If one is missing, do not ask a model.

1. The options, including "none of these" or "do nothing".
2. The fallback, and how long a hold may last.
3. What a wrong answer costs, in each direction.
4. How, and by when, we will know who was right: from the outcome, or from a replay or random share when the outcome depends on what we did.
5. The measure, the trivial rival it has to beat, and the highest harmful-error rate accepted.
6. The exact fields sent, in shadow too. Prefer derived ones: exit code, command name, kind of error. An approved field can still carry a secret, so free text is sent only when nothing else will do, and only after a scan for secrets. Private code goes only where the repository's owner agreed. Whatever does not fit goes to the fallback, unsent.
