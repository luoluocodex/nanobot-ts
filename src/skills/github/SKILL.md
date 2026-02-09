---
name: github
description: Interact with GitHub using the gh CLI.
metadata: '{"nanobot":{"requires":{"bins":["gh"]}}}'
---

# GitHub

Use `gh` for GitHub operations.

## Common Commands

```bash
gh pr checks 55 --repo owner/repo
gh run list --repo owner/repo --limit 10
gh issue list --repo owner/repo --json number,title --jq '.[] | "\(.number): \(.title)"'
```

Always specify `--repo owner/repo` when current directory is not a git repo.
