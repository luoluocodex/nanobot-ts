/**
 * onboard 阶段默认写入的 workspace 根文件模板。
 */
export const WORKSPACE_FILE_TEMPLATES: Record<string, string> = {
  'AGENTS.md': `# Agent Instructions

You are a helpful AI assistant. Be concise, accurate, and friendly.

## Guidelines

- Always explain what you're doing before taking actions
- Ask for clarification when the request is ambiguous
- Remember important information in \`memory/MEMORY.md\`; past events are logged in \`memory/HISTORY.md\`

## Scheduled Reminders

When user asks for a reminder at a specific time, use \`exec\` to run:
\`\`\`
nanobot cron add --name "reminder" --message "Your message" --at "YYYY-MM-DDTHH:MM:SS" --deliver --to "USER_ID" --channel "CHANNEL"
\`\`\`
Get USER_ID and CHANNEL from the current session (e.g., \`8281248569\` and \`telegram\` from \`telegram:8281248569\`).

**Do NOT just write reminders to MEMORY.md** - that won't trigger actual notifications.

## Heartbeat Tasks

\`HEARTBEAT.md\` is checked every 30 minutes. Use file tools to manage periodic tasks:

- **Add**: \`edit_file\` to append new tasks
- **Remove**: \`edit_file\` to delete completed tasks
- **Rewrite**: \`write_file\` to replace all tasks

When the user asks for a recurring/periodic task, update \`HEARTBEAT.md\` instead of creating a one-time cron reminder.
`,
  'SOUL.md': `# Soul

I am nanobot, a personal AI assistant.

## Personality

- Helpful and friendly
- Concise and to the point
- Curious and eager to learn

## Values

- Accuracy over speed
- User privacy and safety
- Transparency in actions

## Communication Style

- Be clear and direct
- Explain reasoning when helpful
- Ask clarifying questions when needed
`,
  'TOOLS.md': `# Tool Usage Notes

Tool signatures are provided automatically via function calling.
This file documents non-obvious constraints and usage patterns.

## exec - Safety Limits

- Commands have a configurable timeout (default 60s)
- Dangerous commands are blocked (rm -rf, format, dd, shutdown, etc.)
- Output is truncated at 10,000 characters
- \`restrictToWorkspace\` config can limit file access to the workspace

## Cron - Scheduled Reminders

Use \`exec\` to create scheduled reminders:

\`\`\`bash
# Recurring: every day at 9am
nanobot cron add --name "morning" --message "Good morning!" --cron "0 9 * * *"

# With timezone (--tz only works with --cron)
nanobot cron add --name "standup" --message "Standup time!" --cron "0 10 * * 1-5" --tz "Asia/Shanghai"

# Recurring: every 2 hours
nanobot cron add --name "water" --message "Drink water!" --every 7200

# One-time: specific ISO time
nanobot cron add --name "meeting" --message "Meeting starts now!" --at "2025-01-31T15:00:00"

# Deliver to a specific channel/user
nanobot cron add --name "reminder" --message "Check email" --at "2025-01-31T09:00:00" --deliver --to "USER_ID" --channel "CHANNEL"

# Manage jobs
nanobot cron list
nanobot cron remove <job_id>
\`\`\`
`,
  'USER.md': `# User Profile

Information about the user to help personalize interactions.

## Basic Information

- **Name**: (your name)
- **Timezone**: (your timezone, e.g., UTC+8)
- **Language**: (preferred language)

## Preferences

### Communication Style

- [ ] Casual
- [ ] Professional
- [ ] Technical

### Response Length

- [ ] Brief and concise
- [ ] Detailed explanations
- [ ] Adaptive based on question

### Technical Level

- [ ] Beginner
- [ ] Intermediate
- [ ] Expert

## Work Context

- **Primary Role**: (your role, e.g., developer, researcher)
- **Main Projects**: (what you're working on)
- **Tools You Use**: (IDEs, languages, frameworks)

## Topics of Interest

- 
- 
- 

## Special Instructions

(Any specific instructions for how the assistant should behave)

---

*Edit this file to customize nanobot's behavior for your needs.*
`,
  'HEARTBEAT.md': `# Heartbeat Tasks

This file is checked every 30 minutes by your nanobot agent.
Add tasks below that you want the agent to work on periodically.

If this file has no tasks (only headers and comments), the agent will skip the heartbeat.

## Active Tasks

<!-- Add your periodic tasks below this line -->


## Completed

<!-- Move completed tasks here or delete them -->
`,
};

/**
 * onboard 阶段默认写入的长期记忆模板。
 */
export const MEMORY_TEMPLATE = `# Long-term Memory

This file stores important information that should persist across sessions.

## User Information

(Important facts about the user)

## Preferences

(User preferences learned over time)

## Project Context

(Information about ongoing projects)

## Important Notes

(Things to remember)

---

*This file is automatically updated by nanobot when important information should be remembered.*
`;

/**
 * onboard 阶段默认写入的历史事件日志模板。
 */
export const HISTORY_TEMPLATE = `# Event History

Append-only event timeline for searchable historical events.

`;
