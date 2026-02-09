---
name: cron
description: Schedule reminders and recurring tasks.
metadata: '{"nanobot":{"always":true}}'
---

# Cron

Use the `cron` tool to schedule reminders or recurring tasks.

## Modes

1. Reminder: sends plain message to user.
2. Task: stores task instruction and lets agent execute on each tick.

## Examples

```text
cron(action="add", message="Time to take a break!", every_seconds=1200)
cron(action="add", message="Check project status and summarize", every_seconds=3600)
cron(action="list")
cron(action="remove", job_id="abc123")
```
