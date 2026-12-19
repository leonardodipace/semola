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
- Branch: if the task or issue suggests a branch name, rename to exactly that (`git branch -m <name>`) before writing code. Otherwise `<firstname>/<kebab-summary>`.
- Tests go into the existing colocated `*.test.ts`, next to the closest case. Never create a new test file unless no test file covers that module or topic (per `AGENTS.md` module layout), and then ask first. Every test asserts Semola behavior, not a library or the platform, and duplicates no existing case.
- Only one agent runs `bun test` or starts containers at a time (shared ports, Redis, Postgres). During a round that is the adversary; QA runs after it or uses unique container names and ports.

## Models

Pick the cheapest model that can do the job. Pass `model` and `effort` on every Agent call.

| Role | Who | Model | Effort |
|------|-----|-------|--------|
| Orchestrate, plan, implement, triage, fix, rethink | you | Opus 5.5 | high |
| Scout (find precedents, callers, tests) | Explore agent | haiku | low |
| Correctness | fresh general-purpose agent | sonnet | medium |
| Adversary (writes breaking tests) | fresh general-purpose agent | sonnet | medium |
| QA (uses the feature like a user) | fresh general-purpose agent | sonnet | medium |
| Simplifier (deslop + size) | fresh general-purpose agent | sonnet | medium |
| Security (only when the diff crosses a trust boundary) | fresh general-purpose agent | sonnet | medium |
| Mechanical runs (tests, `bun check`, LoC stats, greps) | you, or a haiku agent if output is long | haiku | low |
| Settle one disputed finding you cannot settle yourself | fresh agent | opus | high |

Never use Opus for scouting, greps, or running commands. Never use haiku for review or QA.

---

## 1. Clarify

1. Read the task and every file or issue it names, including issue comments. Spawn one scout (brief below). Read every file it returns yourself.
2. Ask every open question (AskUserQuestion, up to 4 per call, repeat). Cover: expected behavior, edge cases, error behavior, public API shape and naming, runtimes (Bun, Node), scope boundaries, docs. Do not guess on behavior. Do not ask what the codebase already decides (file layout, naming style, error helpers).
3. Repeat until a different agent could implement the task with zero assumptions. Then move on.

### Scout

```text
Read-only. For this task, find in the repo:
1. The closest existing precedent in `src/lib/` (path + why it is the closest).
2. The test files covering the touched code, and the closest existing test case to copy.
3. Every caller of anything that will change, including docs examples and the website (`apps/docs/`).
4. Existing helpers, error classes, types, or stdlib APIs the task should reuse, and the related `docs/<module>.md`.
Return a table: path:line | what it is | why relevant. Max 15 rows. No suggestions.
```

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

1. Bugs: reproduce first with a failing test in the colocated `*.test.ts`; run it and see it fail. Features: a failing test per acceptance item, run and seen failing.
2. Write the smallest change that passes, copying the nearest precedent's shape and `AGENTS.md` style. No new helpers or files unless a precedent owns that shape. No comments unless the code cannot be made clear by naming; then one line at most, saying why, not what.
3. Update docs per `AGENTS.md` Documentation.
4. Green gates: `bun test src/lib/<module>` (plus modules whose callers changed), then `bun check`. Outside `src/lib` (docs site, CI, skills): `bun check` plus whatever runs that surface (example: `cd apps/docs && bun run check && bun test examples`), and the adversary and QA target that surface instead of a module.
5. Before round 1, deslop and simplify your own diff against `AGENTS.md` "Code Style" (diff base `origin/main`). Subagents should find what you could not, not what you skipped.

## 4. Loop

Run `git add -A` first (no commit) so new files show up in `git diff origin/main`. Then spawn all applicable roles in ONE message, each a fresh agent (never a fork, never a reused agent; forks share your blind spots). Brief each with only: the role brief below, the approved plan, the repo path, `git diff origin/main` as the target, and the decided list with reasons. Never your opinion of the code.

Every brief starts with: "Read `.agents/skills/caveman/SKILL.md` and follow it for all prose. Read `AGENTS.md` for repo conventions."

Every brief ends with the output contract:

```text
Return findings, most severe first, one per line:
<path>:<line> | <bug|regression|test|qa|slop|size|convention|security|docs> | <what breaks, with evidence> | <smallest fix>
Evidence = a command and its output, a failing test, or a traced call path. No evidence, no finding.
Skip anything on the decided list unless you have new evidence.
If nothing survives, return exactly: NO FINDINGS
```

| Role | When |
|------|------|
| Correctness, Adversary, QA, Simplifier | always |
| Security | diff touches `auth`, crypto, tokens, cookies, headers, SQL building, user-input parsing, or anything that crosses a trust boundary |

### Correctness

```text
Read-only. Do not run repo tests. Review every file in `git diff origin/main`: code, tests, docs, skills, config. Read full files, not hunks.
1. Check each acceptance item is met by the code, not only by a test.
2. Grep every caller of each changed export, type, or behavior (src, tests, docs, apps/docs) and confirm none breaks: signatures, return shapes, error types, defaults.
3. Trace the unhappy paths: missing input, external call failure, partial writes, cleanup after errors.
Report only what you traced to a concrete break.
List every claim the code or its comments rely on ("never", "always", "cannot both match", "runs first") and try to break each.
Check boundaries: empty and max inputs, ordering and overlap, concurrency and in-flight work, failure and cleanup paths, each supported runtime.
Check docs match the code. Verify findings by running them in a temp dir outside the repo.
Do not run `bun check` (it writes files); use `bunx biome check .` and `bunx tsc --noEmit`.
```

### Adversary

```text
Break this change. List the inputs and states most likely to break it: boundaries, empty/invalid input, repeated and concurrent calls, failures of external calls, cleanup after errors, Bun vs Node differences.
Write each as a test in the existing colocated *.test.ts next to the closest existing case, in its style. Each test asserts Semola behavior, not a library, and duplicates no existing case. Run `bun test src/lib/<module>`. You are the only agent running repo tests this round.
Report each failing case as a finding (test name + failure line). List passing cases under "ADDED (passing):". Edit only test files.
```

### QA

```text
Use the feature the way a user would, not through the unit tests. In a new temp dir outside the repo, run `bun run build` in the repo first, then write a small script that imports the public `semola/<module>` export (or the built `dist/` entry) and exercises the documented usage from `docs/<module>.md` end to end: happy path, typical mistakes, error messages a user would see. Run it on Bun, and on Node when the module claims Node support. Start throwaway containers if the module needs a server (Redis, Postgres) and remove them after.
Report: what you ran, what broke, where the docs, the plan's API preview, and real behavior differ, anything confusing for a user. Do not edit repo files.
```

### Simplifier

```text
Read-only. Assume the change is too big. Read every changed line fresh, including tests, against AGENTS.md "Code Style" and the two nearest sibling modules. "Copied from a precedent" or "the plan asked" is not a pass.
Flag: changes outside the plan's concern (drive-by refactors, renames, formatting of untouched code); lines, branches, files, types, or tests that can be deleted with the plan still met; helpers with one call site; pass-through wrappers; duplicated responsibility (a caller or the platform already does it); frameworks for two or three variants; defensive checks siblings do not have; redundant or duplicate tests; drift from sibling style; comments (code and tests) that restate the code, explain what instead of why, or run longer than one line. For each style finding, name the sibling that shows the convention.
Then answer: is the overall design over-engineered? If yes, describe the smaller design from first principles, as if no code existed, and how many lines it saves.
```

### Security

```text
Read-only. Review the change for: input that reaches SQL, headers, paths, regexes, or eval-like sinks without validation or escaping; secrets or tokens logged, returned, or compared in non-constant time; weak randomness or crypto misuse; auth checks that can be skipped, reordered, or bypassed by malformed input; resource exhaustion from untrusted sizes (unbounded loops, buffers, regex backtracking).
Trace each finding to the exact input a caller would pass and show what happens.
```

### Triage (you)

For each finding:

- **Verify** it yourself (run it, trace it). Reviewers produce false positives. Judge on merit, not on which role raised it. Split findings that bundle several claims and verify each alone; one wrong claim never rejects the rest.
- **Fix** if a real user would hit it or it is a cheap clear fix. Every fix gets a test that fails without it. Rewrite tests that encoded the old wrong behavior.
- **Reject** exotic edge cases, style the repo does not require, and false positives. The finding and the reason go on the decided list. Each item names the exact behavior accepted, never a whole area ("route sort costs a little at compile time", not "the route sort").
- **Ask** the user when a fix drops a feature or changes public behavior they care about.
- Raise the bar as rounds go on; late rounds should mostly reject. Do not re-litigate decided items without new evidence.
- When a fix changes how a rule applies in one place, grep every sibling the rule covers and fix those too before the next round. Never narrow the next round's brief to only the places that broke.

### Rethink, not trim

If the simplifier says the design is over-engineered, or one mechanism keeps producing findings round after round, stop patching. Put the current code aside and redesign from first principles: what is the smallest thing that meets the plan? Compare it to the current code on lines and behavior, apply it if it wins, and say what changed your mind. If the new design drops a feature, ask first.

### Verify and repeat

Read every passing test the adversary added; keep only those that caught a real bug or cover an untested acceptance item, delete the ones that restate existing coverage. Then, every round, fixes or not: re-run the Implement gates (`bun test` for touched modules, `bun check`, real runtime when behavior is runtime-specific) and the step 5 self deslop. Re-read code you wrote in earlier rounds as if someone else wrote it; fixes create the next bug.

Hot path touched: benchmark against a baseline worktree at the merge base (detached `git worktree add` at a unique path, junction `node_modules`, remove both after). Say when numbers are within noise.

Stop only when one full round returns NO FINDINGS (or only rejected ones) from every role that ran: no bugs, no failing adversarial tests, QA clean, nothing left to cut. One clean role is not a clean round. Keep a one-line log per round.

After 4 rounds with real findings still coming, stop and report to the user what keeps failing instead of looping on.

## 5. Summary

Ready means all of:

- Every acceptance item maps to a passing test or QA evidence.
- Last round: zero verified findings from every role that ran.
- Gates green: touched tests, `bun check`, self deslop applied to the diff.

Then reply, short, once. Leave the changes uncommitted.

1. What was built or fixed, and the design chosen.
2. Each acceptance item with the test name or QA evidence that proves it. An item with neither is not done.
3. Rounds run, one line each: fixed, rejected, redesigned.
4. Decided list: each rejected finding with its one-line reason.
5. Net LoC: source vs tests vs docs (`git diff origin/main --shortstat -- src ':!*.test.ts'`, `-- '*.test.ts'`, `-- docs`, plus untracked files).
6. `bun test`, `bun check`, and QA status, including what ran on a real runtime.
7. Draft PR description: a one-line summary plus a few short bullets in plain language on what changed for the user or API, bug fixes, and breaking changes. No Testing section, no file-by-file list, no implementation detail the diff already shows.
