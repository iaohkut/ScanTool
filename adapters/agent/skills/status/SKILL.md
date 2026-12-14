---
name: status
description: Summarize the ScanTool backend, its running tasks and the most severe open findings.
disable-model-invocation: true
---

Give a short ScanTool status report. Follow the `operate` skill's rules.

1. Call `scantool_health`. If the backend is unreachable or has no LLM configured, say so and stop.
2. Call `scantool_list_tasks` and group the tasks by status. Show at most 10 tasks, running ones first,
   with ID, name and status.
3. Call `scantool_list_findings` with severity `critical` and then `high`, limit 5 each.
4. End with one line suggesting the next useful command, such as `/scantool:findings <task-id>`.

Keep the whole report under 25 lines and in the user's language.
