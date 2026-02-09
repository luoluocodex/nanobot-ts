# Compatibility Allowlist Differences

## Scope
This document records only approved compatibility differences defined in `migration/api-compat.spec.yml`.
Any difference not listed here is treated as a migration regression.

## Allowlist Items
1. `web_readability_text_content`
Meaning: Web readability extraction output may differ between Python and Node.js implementations.
Reason: Parser/library behavior is language-runtime specific.
Verification: Compare structure and key facts, not exact text bytes.

2. `llm_natural_language_output`
Meaning: Free-form natural language responses from LLM can vary.
Reason: Non-deterministic generation even with equivalent prompts.
Verification: Validate contract fields and tool behavior, not exact wording.

3. `log_line_format`
Meaning: Human-readable log line formatting can differ.
Reason: Logging implementation and framework differ across runtimes.
Verification: Enforce stable searchable fields (`module`, `action`, `errorType`, context IDs).
