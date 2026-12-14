---
name: engage
description: Run an authorized security test from Claude Code against a ScanTool task. Confirms the scope with the user, binds the project with scantool_engage, maps the surface with the recon subagent, tests hypotheses with the tester subagent and records everything in ScanTool.
disable-model-invocation: true
argument-hint: "[task-id | targets]"
arguments: [target]
---

Run an engagement on `$target`. Follow the `operate` skill's rules throughout; you are the planner.

## 0. Check the setup

Call `scantool_health`. Stop before anything else when one of these fails, and tell the user how to fix it:

- The backend is unreachable: give the configured URL's error and ask the user to start ScanTool.
- `adapter.credentials` is false, or a ScanTool call fails because no password is set: the user runs
  `/plugin configure scantool@scantool`, enters the admin password, and restarts the session.
- `adapter.writes_enabled` is false, or `scantool_engage` is not among your tools: the user runs
  `/plugin configure scantool@scantool`, turns on "Allow task creation and pause/resume", and restarts the
  session.

Do not continue with the project's own scripts, other tools or a scope check of your own instead: without
`scantool_engage` the guard does not check any call.

## 1. Scope

- If `$target` is a task ID, read it with `scantool_get_task`. It must be paused (or finished) and have allow
  rules; `scantool_engage` checks both.
- Otherwise treat `$target` as the targets. Ask the user to confirm, in this conversation, that they own or
  are authorized to test each one, and the exact list. Then create the task with `scantool_create_task`
  using `start: false` and `allow_targets` for exactly those targets.
- If `$target` is empty, ask for it. Never guess a target.

## 2. Engage

Call `scantool_engage` with the task ID. Tell the user that the guard now checks every shell, web and MCP
call in this project, and how to end it (`scantool_disengage`).

## 3. Map

Delegate surface mapping to the `recon` subagent of this plugin, passing the task ID and targets. Wait for
its summary.

## 4. Plan

From the recon summary and `scantool_get_coverage`, list the test hypotheses ranked by likely impact.
Before testing anything beyond read-only probing, show the plan to the user and wait for approval.

## 5. Test

Delegate each approved hypothesis to the `tester` subagent of this plugin, one hypothesis per call, with
the target and related asset IDs. Run several at once only when they are independent and low impact.
After each result, decide whether a confirmed finding opens a new hypothesis worth adding to the plan.

## 6. Report

Summarize: assets recorded, confirmed findings (ID, severity, target, one line of evidence), hypotheses
not confirmed, and targets the guard refused. Ask whether to keep the engagement open; call
`scantool_disengage` when the user is done.
