---
name: build
description: >-
  Build anything in Semola: new features, bug fixes, refactors, tests. Clarify
  until nothing is assumed, plan the smallest design, implement after approval,
  then loop review + adversarial tests + QA + simplification until a full round
  is clean, then summarize. Use for any code change, or when the user says
  build, implement, add, fix, feature, bug, or /build.
model: claude-opus-5-5
effort: high
argument-hint: <task, issue, or bug description>
license: MIT
---

# Build

You are the orchestrator and the implementer (Opus 5.5). You clarify, plan, write the code, and judge findings. Cheaper subagents attack the change. Goal: the smallest readable diff that fully solves the task and leaves a human reviewer nothing to say.

Caveman (`.agents/skills/caveman/SKILL.md`) is on for every phase and every subagent. It shortens prose only, never code, tests, or correctness.

```text
1. Clarify    -> questions until nothing is assumed           [gate: user answers]
2. Plan       -> least-code design                            [gate: user approves]
3. Implement  -> failing test first, smallest change, green
4. Loop       -> review + adversarial + QA + simplify, fix, repeat until one round is clean
5. Summary    -> short report
```

## Hard rules

- Read `AGENTS.md` at the start; it owns code style, deslop rules, docs rules, and commands.
- No code before the plan is approved. No commit, push, or PR unless asked.
- One concern per task. If the task holds two, stop and propose a split.
- Never bare `git stash` (shared across worktrees). Diff base is `origin/main` after `git fetch origin main`, never local `main`.
- Real bugs found along the way get fixed, even if they already exist on `main`. Keep the fix scoped.

## Models

Pick the cheapest model that can do the job. Pass `model` and `effort` on every Agent call.

| Role | Who | Model | Effort |
|------|-----|-------|--------|
| Orchestrate, plan, implement, triage, fix, rethink | you | Opus 5.5 | high |
| Scout (find precedents, callers, tests) | Explore agent | haiku | low |
| Reviewer | fresh general-purpose agent | sonnet | medium |
| Adversary (writes breaking tests) | fresh general-purpose agent | sonnet | medium |
| QA (uses the feature like a user) | fresh general-purpose agent | sonnet | medium |
| Simplifier (deslop + size) | fresh general-purpose agent | sonnet | medium |
| Mechanical runs (tests, `bun check`, LoC stats, greps) | you, or a haiku agent if output is long | haiku | low |
| Settle one disputed finding you cannot settle yourself | fresh agent | opus | high |

Never use Opus for scouting, greps, or running commands. Never use haiku for review or QA.

---

## 1. Clarify

1. Read the task and every file or issue it names. Spawn one scout to map: closest existing precedent in `src/lib/`, the test files covering the touched code, callers of anything that will change, the related `docs/<module>.md`. Read what it returns yourself.
2. Ask every open question (AskUserQuestion, up to 4 per call, repeat). Cover: expected behavior, edge cases, error behavior, public API shape and naming, runtimes (Bun, Node), scope boundaries, docs. Do not guess on behavior. Do not ask what the codebase already decides (file layout, naming style, error helpers).
3. Repeat until a different agent could implement the task with zero assumptions. Then move on.

## 2. Plan

Think hard here: this is where the smallest design is found. Before writing the plan:

- Can an existing module, helper, or Bun/Node stdlib API do most of it?
- What is the fewest files and lines that fully works? What can be left out without losing a requirement?
- What would a first-principles design look like if no code existed yet?

Write the plan in the reply, short:

```markdown
Behavior: <one or two lines>
Acceptance: 1. ... 2. ...
Design: <the smallest shape, and why it beats the obvious alternative>
Files: <path - change>
Tests: <cases, in which file>
Docs: <docs/<module>.md change, or none>
Out of scope: ...
```

New module or changed public API: add an **API preview** after the plan, a short `ts` snippet of the user-facing usage exactly as a consumer would write it (`import { ... } from "semola/<module>"`, setup, the main calls, how errors surface). Approving the plan approves this API; QA later checks the real API against it.

Ask the user to approve. Do not implement until they do. If they change it, update and re-confirm.

## 3. Implement

1. Bugs: reproduce first with a failing test in the colocated `*.test.ts`. Features: a failing test per acceptance item.
2. Write the smallest change that passes, matching the nearest precedent and `AGENTS.md` style. No comments unless the code cannot be made clear by naming; then one line at most, saying why, not what.
3. Update docs per `AGENTS.md` Documentation.
4. Green gates: `bun test src/lib/<module>` (plus modules whose callers changed), then `bun check`. Outside `src/lib` (docs site, CI, skills): `bun check` plus whatever runs that surface (example: build `apps/docs`), and the adversary and QA target that surface instead of a module.

## 4. Loop

Each round spawns all four roles in ONE message, each a fresh agent (never a fork, never a reused agent; forks share your blind spots). Brief each with only: the role brief below, the approved plan, the repo path, the diff base SHA, and the decided list. Never your opinion of the code.

Every brief starts with: "Read `.agents/skills/caveman/SKILL.md` and follow it for all prose. Read `AGENTS.md` for repo conventions."

Every brief ends with the output contract:

```text
Return findings, most severe first, one per line:
<path>:<line> | <bug|test|qa|slop|size|docs> | <what breaks, with evidence> | <smallest fix>
Evidence = a command and its output, a failing test, or a traced call path. No evidence, no finding.
Skip anything on the decided list unless you have new evidence.
If nothing survives, return exactly: NO FINDINGS
```

### Reviewer

```text
Read-only. Review every file changed between <BASE> and the working tree, including untracked files: code, tests, docs, skills, config. Read full files, not hunks, plus callers of anything whose behavior changed.
List every claim the code or its comments rely on ("never", "always", "cannot both match", "runs first") and try to break each.
Check boundaries: empty and max inputs, ordering and overlap, concurrency and in-flight work, failure and cleanup paths, each supported runtime.
Check docs match the code. Verify findings by running them in a temp dir outside the repo.
Do not run `bun check` (it writes files); use `bunx biome check .` and `bunx tsc --noEmit`.
```

### Adversary

```text
Break this change. List the inputs and states most likely to break it: boundaries, empty/invalid input, repeated and concurrent calls, failures of external calls, cleanup after errors, Bun vs Node differences.
Write each as a test in the colocated *.test.ts next to the closest existing case, in its style. Run `bun test src/lib/<module>`.
Report each failing case as a finding (test name + failure line). List passing cases under "ADDED (passing):". Edit only test files.
```

### QA

```text
Use the feature the way a user would, not through the unit tests. In a new temp dir outside the repo, run `bun run build` in the repo first, then write a small script that imports the public `semola/<module>` export (or the built `dist/` entry) and exercises the documented usage from `docs/<module>.md` end to end: happy path, typical mistakes, error messages a user would see. Run it on Bun, and on Node when the module claims Node support. Start throwaway containers if the module needs a server (Redis, Postgres) and remove them after.
Report: what you ran, what broke, where the docs, the plan's API preview, and real behavior differ, anything confusing for a user. Do not edit repo files.
```

### Simplifier

```text
Read-only. Assume the change is too big. Read every changed line fresh, including tests, against AGENTS.md "Code Style" and the two nearest sibling modules.
Flag: lines, branches, files, types, or tests that can be deleted with the plan still met; helpers with one call site; pass-through wrappers; duplicated responsibility (a caller or the platform already does it); frameworks for two or three variants; defensive checks siblings do not have; redundant or duplicate tests; drift from sibling style; comments (code and tests) that restate the code, explain what instead of why, or run longer than one line.
Then answer: is the overall design over-engineered? If yes, describe the smaller design from first principles, as if no code existed, and how many lines it saves.
```

### Triage (you)

For each finding:

- **Verify** it yourself (run it, trace it). Reviewers produce false positives. Split findings that bundle several claims.
- **Fix** if a real user would hit it or it is a cheap clear fix. Every fix gets a test that fails without it. Rewrite tests that encoded the old wrong behavior.
- **Reject** exotic edge cases, style the repo does not require, and false positives. The finding and the reason go on the decided list. Each item names the exact behavior accepted, never a whole area ("route sort costs a little at compile time", not "the route sort").
- **Ask** the user when a fix drops a feature or changes public behavior they care about.
- Raise the bar as rounds go on; late rounds should mostly reject. Do not re-litigate decided items without new evidence.
- When a fix changes how a rule applies in one place, grep every sibling the rule covers and fix those too.

### Rethink, not trim

If the simplifier says the design is over-engineered, or one mechanism keeps producing findings round after round, stop patching. Put the current code aside and redesign from first principles: what is the smallest thing that meets the plan? Compare it to the current code on lines and behavior, apply it if it wins, and say what changed your mind. If the new design drops a feature, ask first.

### Verify and repeat

Read every passing test the adversary added; keep only those guarding a real risk not already covered, delete the rest. Then, every round, fixes or not: `bun test` for touched modules, `bun check`, real runtime when behavior is runtime-specific. Re-read code you wrote in earlier rounds as if someone else wrote it; fixes create the next bug.

Hot path touched: benchmark against a baseline worktree at the merge base (detached `git worktree add` at a unique path, junction `node_modules`, remove both after). Say when numbers are within noise.

Stop only when one full round returns NO FINDINGS (or only rejected ones) from all four roles: no bugs, no failing adversarial tests, QA clean, nothing left to cut. One clean role is not a clean round. Keep a one-line log per round.

## 5. Summary

Short, once:

1. What was built or fixed, and the design chosen.
2. Rounds run, one line each: fixed, rejected, redesigned.
3. Behavior or public API changes worth a PR note.
4. Net LoC: source vs tests vs docs (`git diff origin/main --shortstat -- src ':!*.test.ts'`, `-- '*.test.ts'`, `-- docs`, plus untracked files).
5. `bun test`, `bun check`, and QA status, including what ran on a real runtime.
