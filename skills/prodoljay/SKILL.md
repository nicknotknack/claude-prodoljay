---
name: prodoljay
description: Schedule a prompt for Claude Code to run later, in this same tab (same session), a new tab or a new window. Use only when the user asks to send, continue or run something later or at a given time.
argument-hint: <time> [-t new tab | -w new window]  (type after your prompt)
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/bin/prodoljay.mjs" *)
---

Schedule the prompt; do not carry it out now. This also applies when the user typed `<prompt> /prodoljay <time>` and it reached you: the plugin hook missed it, so schedule it yourself.

```bash
node "${CLAUDE_PLUGIN_ROOT}/bin/prodoljay.mjs" schedule <time> [flags] <<'PROMPT'
<prompt>
PROMPT
```

**Where it runs**

| Flag | Where | Choose when |
|---|---|---|
| none | This tab, same session with all its context (Ghostty on macOS) | Continuing the current work. Default |
| `-t` | New tab, new session (Ghostty on macOS) | Separate work, or the user asks for a tab |
| `-w` | New window, new session (macOS, Windows) | The user asks for a window, or the terminal is not Ghostty |

**Time**, local: `17:00`, `7pm`, `"2026-10-22 09:00"`, `+2h`, `+1h30m`, `+20s`. A clock time already past today means tomorrow. If the user gave no time and it doesn't follow from the conversation, ask.

**Only with `-t` or `-w`:** `--dir <path>` (default: current directory), `--effort <level>`, `--safe`. Without `--safe` the new session runs in `bypassPermissions` mode, so add `--safe` unless this session is in that mode too or the user asked for it.

**Prompt:** use the user's text as is. If they ask you to write it, keep to what they asked for. A new session knows nothing of this conversation: include the paths, state and limits it needs.

Then tell the user, in their language: when and where it will run, the id for `/prodoljay-cancel`, and to keep the tab (or the new tab or window) open. If the command fails, say that nothing was scheduled and why.
