# Installing the PasteShield MCP server (for AI agents such as Cline)

PasteShield is a local stdio MCP server with no dependencies, no API key and no account. It masks secrets in code before the agent sends it to a model, and restores them locally.

## Requirements

- Node.js 16 or newer (`npx` fetches the `pasteshield` package from npm).

## Steps

1. Add this entry to the MCP settings file (for Cline: `cline_mcp_settings.json`, opened from the MCP Servers panel → Configure). Keep any servers already there.

   ```json
   {
     "mcpServers": {
       "pasteshield": {
         "command": "npx",
         "args": ["-y", "pasteshield", "--mcp"]
       }
     }
   }
   ```

2. No environment variables are required. Optional: set `PASTESHIELD_WORKSPACE_ROOT` to the project folder; `restore_snippet` and `audit_workspace_secrets` only read and write inside it (default: the server's working directory).
3. Save the file; the client starts the server. Check that it lists three tools: `sanitize_snippet`, `restore_snippet` and `audit_workspace_secrets`.

## Agent hooks (optional)

To mask what Claude Code, Cursor, GitHub Copilot CLI, Gemini CLI, OpenAI Codex CLI or OpenCode read on their own, run `npx -y pasteshield hook install --claude` (or `--cursor`, `--copilot`, `--gemini`, `--codex`, `--opencode`). Codex also needs the hooks trusted once in its `/hooks` view; OpenCode loads its plugin after a restart.

## Quick check

Call `sanitize_snippet` with `text` set to `OPENAI_API_KEY=sk-proj-` followed by 40 random letters. The result shows `<OPENAI_KEY_1>` in place of the key.
