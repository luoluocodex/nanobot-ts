---
name: tmux
description: Remote-control tmux sessions for interactive CLI workflows.
metadata: '{"nanobot":{"requires":{"bins":["tmux"]}}}'
---

# tmux

Use tmux when interactive TTY is required.

## Quick Start

```bash
SOCKET_DIR="${NANOBOT_TMUX_SOCKET_DIR:-${TMPDIR:-/tmp}/nanobot-tmux-sockets}"
mkdir -p "$SOCKET_DIR"
SOCKET="$SOCKET_DIR/nanobot.sock"
SESSION=nanobot-shell

tmux -S "$SOCKET" new -d -s "$SESSION" -n shell
tmux -S "$SOCKET" send-keys -t "$SESSION":0.0 -- 'python3 -q' Enter
```

## Helpers

- `scripts/find-sessions.sh`: list sessions across sockets.
- `scripts/wait-for-text.sh`: poll pane output until pattern appears.
