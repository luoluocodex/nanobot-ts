---
name: summarize
description: Summarize URLs, files, and videos.
metadata: '{"nanobot":{"requires":{"bins":["summarize"]}}}'
---

# Summarize

Use `summarize` CLI for quick summaries.

## Examples

```bash
summarize "https://example.com" --model google/gemini-3-flash-preview
summarize "/path/to/file.pdf" --model google/gemini-3-flash-preview
summarize "https://youtu.be/dQw4w9WgXcQ" --youtube auto
```

If user asks for transcript and output is too long, return a concise summary first.
