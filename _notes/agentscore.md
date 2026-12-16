---
tags: [project, open-source, evals]
status: public
repo: https://github.com/iamwaleediqbal/agentscore
live: https://agentscore-sigma.vercel.app
stack: [Python, httpx, Playwright, Next.js, OpenRouter]
updated: 2026-12-17
---

# agentscore

The harness. It drives an application in a real browser, grades what the agent left behind, and repeats it enough times for the number to mean something. Main open source project.

See [[agentscore Architecture]]. Works with [[clickmail]] and [[polyact]]. Back to [[Home]].

## Proof

* 48 published runs across 5 models, rescored for $0.65.

## How one run works

1. Pick a task and a model. A task is a sentence a person could follow plus the check that says what a finished job looks like.
2. Open clickmail in Chromium through Playwright. Nothing is stubbed.
3. Snapshot the starting state of the app.
4. Let the model act one turn at a time, with a screenshot (computer use) or a written list of controls.
5. Grade the end state, not the route taken.

## State of the repo

* 16 commits. Latest (Nov 17, 2026): `npm run regrade` to rescore every published run from its snapshots.
* CLI: `agentscore` (Python package `agentscore` 0.1.0).

## Open items

* `pyproject.toml` depends on polyact by git URL. Switch to `polyact>=0.1.0` once polyact is on PyPI. See [[POLYACT_PLAN]].
