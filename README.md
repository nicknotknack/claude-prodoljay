# prodoljay

Send a prompt to Claude Code later. Write your prompt, add `/prodoljay <time>` at the end, and at that time it arrives in the same tab, continuing the same session.

```
continue /prodoljay 17:00
```

Scheduling doesn't call the model or use tokens: a local hook handles the message.

## Install

Run these two commands, then restart Claude Code:

```bash
claude plugin marketplace add nicknotknack/claude-prodoljay
claude plugin install prodoljay@prodoljay
```

**You need:** Claude Code, Node.js 18+, and `claude` on your PATH. No other dependencies.

| Where | Same tab | New tab `-t` | New window `-w` |
|---|:---:|:---:|:---:|
| [Ghostty](https://ghostty.org) on macOS | ✓ | ✓ | ✓ |
| Other terminals on macOS (opens Terminal.app) | — | — | ✓ |
| Windows | — | — | ✓ |

**Check that it works:** send `say ok /prodoljay +20s`. You should see `🟣 prodoljay …` right away, and the prompt arrives 20 seconds later. If macOS asks to let your terminal control Ghostty or Terminal, click **Allow**.

If the message goes to the model instead, restart Claude Code and check that `/hooks` lists a `UserPromptSubmit` hook from prodoljay.

**Update:**

```bash
claude plugin marketplace update prodoljay
claude plugin update prodoljay@prodoljay
```

**Uninstall:** `claude plugin uninstall prodoljay@prodoljay`

## Usage

Put the command **after** your prompt.

| Command | What happens at the set time |
|---|---|
| `<prompt> /prodoljay <time>` | The prompt is sent to this tab |
| `<prompt> /prodoljay <time> -t` | A new session starts in a new **t**ab |
| `<prompt> /prodoljay <time> -w` | A new session starts in a new **w**indow |
| `/prodoljay-list` | Shows prompts still waiting to run (`--all`: history too) |
| `/prodoljay-cancel <id \| all>` | Cancels scheduled prompts |

You can also ask Claude in your own words: "send this to a new tab at 17:00". Claude then schedules it itself, which does use tokens.

**Time:** `00:15`, `12:15 AM`, `7pm`, `2026-10-22 09:00`, `+2h`, `+1h30m`, `+20s`. A clock time that has already passed today means tomorrow.

**Options for `-t` and `-w`:**

| Option | Effect |
|---|---|
| `--dir <path>` | Working directory. Default: the current one |
| `--effort <level>` | Effort level of the new session |
| `--safe` | Keeps permission prompts on |

> [!WARNING]
> Without `--safe`, a new session runs in `bypassPermissions` mode: it acts without asking for approval.

```
continue /prodoljay 17:00
build the frontend from SPEC.md /prodoljay 00:15 -t --effort xhigh
update dependencies /prodoljay +2h -w --dir ~/code/api
```

### Pasted text and images

Both are carried over, to the same tab as well as a new tab or window. Pasted text is sent in full. Pasted images are copied when you schedule, and `[Image #1]` becomes `[Image #1: @<path to the copy>]`, which Claude Code attaches again. The confirmation says how many images were attached, and warns about any that weren't.

### Same tab

The prompt uses the session's current permission mode and effort. Ghostty isn't brought to the front.

The confirmation appears under Claude Code's yellow `UserPromptSubmit operation blocked by hook` line. That line is expected: it means the message was kept away from the model. It shows the full prompt, so you can check that nothing is missing. The confirmation doesn't count down; `/prodoljay-list` shows the time left.

- Keep the tab and Claude Code open.
- Don't leave a dialog open there: Enter may answer it.
- While waiting, the tab is titled `🟣 <run time> <first 16 words of the prompt>`. If you keep working there, [ghostty-tab-status](https://github.com/nicknotknack/claude-tab-status-for-ghosty) 0.4.0+ shows its own status and returns to 🟣 when claude is done; without it, the title stays replaced.
- After scheduling, wait for the input to clear before typing. Claude Code puts the blocked command back, and prodoljay removes it with `Ctrl+U`.
- An unsent draft is set aside with `Ctrl+S` (prompt stash) and returns after the prompt is sent. If the prompt starts with `/`, press `Ctrl+S` to get the draft back.

Rare cases where a draft is affected:

- Typing at the exact moment of sending can mix your keys into the prompt.
- If you stashed a draft yourself and left the input empty, it is sent together with the prompt.
- If you have a stashed draft and another one in the input, the second replaces the first.

These shortcuts are Claude Code's defaults. If you remapped them, sending to the same tab may not work as described.

### New tab or window

It opens as soon as you schedule, so nothing has to open at the run time. In Ghostty you are returned to the tab you were in. The new one shows a countdown and the full prompt (scroll up if it is longer than the screen), then starts `claude`.

- Keep it open: closing it drops the prompt.
- The tab you scheduled from goes back to 🟢 if ghostty-tab-status marked it 🟠, or to 🟣 if another prompt is waiting for that tab.
- In Ghostty, `/prodoljay-cancel` closes it. Cancelling a same-tab prompt never closes anything.
- While waiting, the tab is titled `🟣 <run time> <first 16 words of the prompt>`. Once claude starts, the title is left to claude or to tab-title plugins such as ghostty-tab-status.

## Troubleshooting

| Problem | What to do |
|---|---|
| Nothing happened | Run `/prodoljay-list`. `failed` shows the reason; `lost` means the waiting process is gone (closed tab, restart, logout), so schedule again |
| macOS blocks control of the terminal | System Settings → Privacy & Security → Automation |
| The computer fell asleep | Keep it plugged in with the lid open |
| You need logs for a same-tab prompt | `~/.claude/prodoljay/jobs/<id>/waiter.log` |

## What it runs

All logic is in [`bin/prodoljay.mjs`](bin/prodoljay.mjs), a single Node.js file with no dependencies. It makes no network requests.

- **Hook:** `UserPromptSubmit` reads each message you submit and acts only on `/prodoljay`. It blocks that message, so it isn't sent to the model.
- **Waiting:** a Node.js process, in the background for the same tab or inside the new tab or window.
- **Staying awake:** `caffeinate` on macOS, `SetThreadExecutionState` through PowerShell on Windows. The computer must stay on and logged in.
- **Terminal control:** `osascript` with Ghostty or Terminal.app, `cmd /c start` on Windows. Before typing into your tab, prodoljay checks that the same `claude` process is still in the foreground there.
- **Storage:** job files, prompts, copies of pasted images and logs in `~/.claude/prodoljay/`.

## Privacy

No data is sent by the plugin. See [PRIVACY.md](PRIVACY.md).

## Support

Telegram [@nicknotknack](https://t.me/nicknotknack) or [GitHub issues](https://github.com/nicknotknack/claude-prodoljay/issues).

## License

MIT
