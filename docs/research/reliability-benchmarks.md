# When does a quota check help?

Two workers can finish the same task. Asking the busy worker first costs
time. In this model, checking capacity first cut refusals from 129 to 14
across 192 tasks. It gained no accepted tasks over retrying on refusal.

## Evidence

The [protocol](../specs/TMR-193.md) and four tests were frozen at
[c6817bd](https://github.com/crbazevedo/turnmesh/commit/c6817bd065bcc6aa262f425829cde4a2560d3bbf).
Run the protocol from a Git checkout. The runner and tests stay out of the
published package. Each row pools three runs by summing counts before
division. Wait is total review ticks among accepted tasks, not a mean.

<figure>

| Policy | Fallback | Finished | Accepted | Lost | Held | Wait | Ticks | Accepted per 100 ticks | Units per acceptance |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Static | Off | 106 | 76 | 5 | 25 | 153 | 554 | 13.72 | 6.28 |
| Reactive | Off | 149 | 106 | 7 | 36 | 218 | 815 | 13.01 | 6.63 |
| Aware | Off | 149 | 106 | 7 | 36 | 218 | 729 | 14.54 | 5.55 |
| Static | On | 106 | 101 | 5 | 0 | 252 | 653 | 15.47 | 4.97 |
| Reactive | On | 149 | 142 | 7 | 0 | 358 | 955 | 14.87 | 5.20 |
| Aware | On | 149 | 142 | 7 | 0 | 358 | 869 | 16.34 | 4.39 |

<figcaption>One serial model with synthetic reviewers. Enabling fallback recovered 36 held reviews for the two retry policies. Neither recovered the seven lost results.</figcaption>
</figure>

Each arm saw 60 unknown readings. Static, reactive and aware attempted
32, 41 and 31 probes against unknown capacity respectively. The aware
reference met the further-study rule on all three seeds in both settings.
It pays nothing to observe capacity. This assumption favors it. Because
capacity resets after every task, this model cannot measure contention,
future quota depletion or the value of saving a scarce reviewer.

## Reproduction limits

Linux x64, Node 20.20.2 and 22.24.0 each passed the four cases and the
disposable soak. Node 24.24.0 was an additional check outside the matrix.
All three returned identical rows. The SHA-256 of JSON.stringify(rows) in
UTF-8 without a trailing newline is
`db086407889cd6495e95d17ec5250fc80dedb780c702055d26228663b762dc1d`.
See the PR receipt for full-suite results. Both macOS cells remain untested.

These are counterfactual policies. The earlier [parity study](scheduling-parity.md)
checks actual selection functions. No live routing, usage, money, independent
provider review or first-run adoption was measured here. The setup needed
two isolated Node binaries on the Linux host. That is setup friction for
this run only. A real onboarding trial needs its own consent and observations.
