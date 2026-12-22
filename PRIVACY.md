# Privacy policy

prodoljay runs entirely on your computer.

- **What it stores:** the text of prompts you schedule, copies of images pasted into them, job metadata (run time, working directory, status, process id) and logs. Everything is kept in `~/.claude/prodoljay/` on your computer.
- **What it sends:** nothing. The plugin makes no network requests and has no server, analytics or telemetry.
- **Retention:** files stay on your computer until you delete them. Deleting `~/.claude/prodoljay/` removes all plugin data.
- **Third parties:** a hook reads submitted messages on your computer to find `/prodoljay`. At the scheduled time, the plugin types your prompt into your terminal or starts your local `claude` CLI with it. That session is handled by Claude Code under Anthropic's terms, like any session you start yourself.

Questions: https://t.me/nicknotknack or https://github.com/nicknotknack/claude-prodoljay/issues
