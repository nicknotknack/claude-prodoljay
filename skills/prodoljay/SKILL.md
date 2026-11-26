---
name: prodoljay
description: Send a prompt later, to this tab or a new one.
argument-hint: <time> [-t new tab | -w new window]  (type after your prompt)
disable-model-invocation: true
---

The prodoljay hook did not handle this message, so nothing is scheduled. Do not execute the request. Tell the user, in their language:

- the command goes after the prompt: `<prompt> /prodoljay <time> [-t | -w]` (`-t` new tab, `-w` new window);
- if they already used that form, the plugin hook is not active: restart Claude Code and check `/hooks`.
