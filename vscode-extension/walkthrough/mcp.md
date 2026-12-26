# Keep API keys out of your MCP configs

PasteShield reads the MCP config files of VS Code (`.vscode/mcp.json` and your user profile), Cursor, Windsurf, Claude Desktop, Claude Code, Gemini CLI and Codex, and lists every key written as plain text with its server, field and a masked preview.

- **VS Code**: Fix replaces each key with `${input:…}`. VS Code asks for the value once and keeps it in secure storage.
- **Cursor**: Fix replaces each key with `${env:NAME}`; set `NAME` in your environment.
- **Other agents**: PasteShield shows where the key is and how to move it out.

Every fix shows the change first and keeps a backup; for a project config it goes outside the project, so it never ends up in git. Nothing leaves your machine.

Run it any time from the Command Palette: **PasteShield: Check MCP Configs for Exposed Keys**.
