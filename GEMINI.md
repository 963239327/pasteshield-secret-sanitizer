# PasteShield

PasteShield's MCP server masks secrets locally, so real keys never reach the model.

- Before you quote, summarize or reason about pasted logs, configs, stack traces or `.env` content, call `sanitize_snippet` on it and work only with the masked text it returns.
- Keep placeholders such as `<OPENAI_KEY_1>` or `<DB_URI_1>` exactly as they are in code, commands and replies. Never guess or invent the real values.
- The extension's hooks mask secrets in tool results. A result shown as `Tool result blocked: …` that ends with a `[PasteShield masked …]` note is the tool's real output with placeholders, and the call ran: use it as it is, do not retry. `write_file` and `replace` get the real values back on disk automatically.
- To restore a file outside those tools, call `restore_snippet` with the code and an `outputPath` inside the workspace. It writes the restored file locally and reports only the file and a count. Placeholders map back only within the same session, so restore before the CLI restarts.
- To check a folder for leaked secrets before a commit, call `audit_workspace_secrets`.
