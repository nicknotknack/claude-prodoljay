---
name: prodoljay-list
description: List prompts scheduled with /prodoljay, with their run time and status. Use when the user asks what is scheduled or whether a scheduled prompt ran.
argument-hint: [--all]
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/bin/prodoljay.mjs" *)
---

Run `node "${CLAUDE_PLUGIN_ROOT}/bin/prodoljay.mjs" list $ARGUMENTS` and show the result as a short table in the user's language: id, status, run time (with time remaining for pending jobs), target (same tab, new tab, new window), directory, prompt.

Statuses: `pending`, `sent` (typed into the original tab), `running` (claude started in a new tab or window), `finished`, `cancelled`, `failed` (include the error), `lost` (the waiting process is gone: tab closed, restart or logout; offer to reschedule).

Without `--all`, only prompts still waiting to run are shown (`pending`, or `lost` if their waiting process is gone). `--all` adds the history.
