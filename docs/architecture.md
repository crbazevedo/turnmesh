# TurnMesh Architecture

```mermaid
flowchart LR
  YAML["workflow.yaml"] --> CTRL["Control Plane (fast tick)"]
  CTRL --> TRI["triage (classify + reconcile + RCA)"]
  CTRL --> BUD["budget (rolling 5h/7d + empirical cap)"]
  CTRL --> DISP["dispatch (PATH-enriched CLI adapters)"]
  DISP --> H["Harnesses (CLI workers)"]
  CTRL -. bounded sidecars .-> SIDE["verify / review / report"]
  TRI --> STATE["Atomic State (tmp + rename)"]
  BUD --> STATE
  CTRL --> STATE
```
