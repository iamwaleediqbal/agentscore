---
tags: [architecture]
project: "[[agentscore]]"
updated: 2026-12-17
---

# agentscore Architecture

```mermaid
flowchart LR
  suites["suites/<br/>tasks and checks"] --> runner["runner<br/>src/agentscore, web/runner"]
  runner -->|model calls| model["Models via OpenRouter"]
  model -->|raw actions| polyact["polyact<br/>normalize actions"]
  polyact --> runner
  runner -->|Playwright, Chromium| env["clickmail<br/>window.clickmail contract"]
  env -->|state snapshots| runner
  runner --> graders["graders<br/>deterministic first"]
  graders --> results[("results/<br/>committed runs")]
  results --> console["web/<br/>Next.js console"]
  results --> site["Portfolio Site chart"]
```

## Design rules

* The environment holds no grader, so it cannot score itself. The harness owns tasks, runs, models and keys.
* Grade the final state of the app, not the path the agent took.
* Deterministic checks first. A judge model only where a check cannot decide.
* Runs are committed as data, so the console, the regrade command and the portfolio chart all read the same records.
