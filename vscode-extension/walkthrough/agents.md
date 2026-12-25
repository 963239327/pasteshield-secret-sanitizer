# Protect AI coding agents with hooks

Agents read `.env` files, logs and command output on their own, so no paste command sees it. PasteShield's agent hooks run inside the agent:

- **What the agent reads** reaches the model with placeholders such as `<OPENAI_KEY_1>`.
- **What the agent writes** gets your real values back, so files on disk stay correct.
- **Prompts with secrets** are stopped with a masked copy to send instead.

**PasteShield: Protect AI Coding Agents** finds Claude Code, Codex, Cursor, Copilot CLI, Gemini CLI and OpenCode on this machine and installs the hooks for you or for this project, in a terminal you can watch. Your other hooks are kept, and the same command removes PasteShield's entries again.

- **Codex**: open `/hooks` in Codex once and trust the PasteShield entries.
- **OpenCode**: restart it to load the plugin.

The hooks run with Node.js. The placeholder map stays on your machine and is deleted when the session ends.
