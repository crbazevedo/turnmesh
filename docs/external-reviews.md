# Reviews from outside the fleet

Your main reviewer is out of quota and a pull request is waiting. TurnMesh can ask someone else: a free model through OpenRouter, or a reviewer on GitHub. Both are off until you turn them on, and nothing changes if you never do.

## Turn them on

Write `external-review.json` where you run TurnMesh:

```json
{
  "openrouter": { "enabled": true, "models": ["z-ai/glm-5.3:free"] },
  "github": { "enabled": true }
}
```

```bash
turnmesh external-review status
turnmesh external-review openrouter --repo owner/name --pr 12
turnmesh external-review github --repo owner/name --pr 12
```

In a clone, `turnmesh` is `node src/cli.mjs`. Reading a pull request uses `gh`, signed in. Set `enabled` to `false`, or delete the file, to turn them off.

## The OpenRouter key

1. Create a key at [openrouter.ai/keys](https://openrouter.ai/keys).
2. Save it without showing it on the screen:

```bash
(umask 077; printf 'Key: '; read -rs K; { grep -v '^OPENROUTER_API_KEY=' .env.local 2>/dev/null; printf 'OPENROUTER_API_KEY=%s\n' "$K"; } > .env.local.new && mv .env.local.new .env.local); chmod 600 .env.local
```

`.env.local` is ignored by git in this repository; add it to `.gitignore` in yours. TurnMesh refuses the file if other users can read it, and refuses a config that contains a key. An `OPENROUTER_API_KEY` in the environment also works.

## What leaves your computer

- Only the diff and the files it changes, never the whole repository.
- Every call says `data_collection: "deny"`. This leaves out free models whose providers keep data.
- The text is searched for credentials first. If a known pattern is found, nothing is sent, and the log gets the rule and the line, not the value. A secret with an unusual shape can pass.
- A private repository is refused unless you name it in `openrouter.allowPrivateRepos`.

## Never paid (OpenRouter)

- Only a full model name that ends in `:free` is accepted. An alias such as `~lab/latest:free` is refused, because what it points to can change.
- Before each review the public catalog must say the model is still free and supports structured output.
- If one model fails, the next one on your list is tried, and only those.
- An answer from another kind of model, or with a cost, is thrown away and the review stops.

A GitHub reviewer is different: Copilot reviews use your plan's allowance, and can add charges if you turned on extra usage. TurnMesh asks at most `github.dailyLimit` times a day (10 unless you change it).

## Limits of the free tier

OpenRouter allows a free account 50 requests a day and 20 a minute. TurnMesh stops earlier: `dailyLimit` is 40 and `perMinute` is 10 unless you lower them. Every try counts, also the ones that fail, and the day changes at midnight UTC. Free models are shared, so a busy one can refuse for a while. They can also be slow: a review has almost 5 minutes (`timeoutMs`, at most 300000) before the next model is tried. TurnMesh never buys credits. The count comes from one event log: two projects that share a key count apart, and OpenRouter will refuse what goes past its own limit.

## What happens to the findings

They go to the event log with the model that answered, the tokens and the cost, in the shape `review-triage` reads. A finding becomes a fix only after its evidence is checked, like any other. A `reproCode` was written by a model that read someone else's change: read it before you run it, and never run it where your keys are.

`dispatch-plan --reviews external-review.json` sends a review outside when the author is another tool and no independent main reviewer has a free slot and at least 25% of its quota left. Unknown quota does not count as pressure.

## When there is no review

The command answers `unavailable` with a reason, logs it, and the work goes on.

| Reason | What to do |
|---|---|
| `disabled`, `no_key` | Turn it on, or save the key |
| `rate_limited`, `timeout`, `network` | Try later, or add another free model |
| `no_private_provider` | No provider that keeps no data serves this model: choose another |
| `left_free_tier`, `not_free`, `no_structured_output` | Choose another model |
| `daily_limit`, `minute_limit` | Wait |
| `credential_in_diff` | Remove the credential, and replace it if it was real |
| `findings_unusable`, `provider_error`, `no_review_text` | No review happened: try again or choose another reviewer |
| `not_registered` | GitHub took the request but assigned nobody. Check that your plan includes Copilot code review |

GitHub does not say which model reviewed or what it used, so those stay not measured.
