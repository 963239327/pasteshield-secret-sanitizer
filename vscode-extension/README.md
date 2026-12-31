# PasteShield — Redact API Keys & .env Secrets for AI

**Stop leaking production `.env` secrets, API keys, JWTs, database URIs, internal corporate endpoints and PII (emails, card numbers, IBANs) into ChatGPT, Claude, Cursor, or Copilot prompts.**

![PasteShield in VS Code: Copy Sanitized turns the fake keys of a .env into placeholders such as OPENAI_KEY_1 for the AI, then Restore puts the real values back into the answer](https://raw.githubusercontent.com/963239327/pasteshield-secret-sanitizer/main/assets/editor-demo.gif)

**PasteShield** is a **100% local-vault, zero-dependency, reversible** secret sanitizer for VS Code, Cursor, Windsurf, and VSCodium (on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=craftleaf-studio.pasteshield-ai-secret-sanitizer) and, from a verified publisher, the [Open VSX Registry](https://open-vsx.org/extension/craftleaf-studio/pasteshield-ai-secret-sanitizer)). Unlike destructive redaction tools that turn secrets into `***REDACTED***` (breaking AI code replies when you paste them back), PasteShield maps every unique credential to a **deterministic semantic placeholder** in local RAM (`<OPENAI_KEY_1>`, `<DB_URI_1>`, `<INTERNAL_IP_1>`) — and **restores real values in 1 click** when you copy the AI's solution back.

---

## Protect AI Coding Agents (Claude Code, Codex, Cursor, Copilot CLI, Gemini CLI, OpenCode)

Agents read `.env` files, logs and command output on their own, so nothing is pasted. Run **PasteShield: Protect AI Coding Agents** (Command Palette or the status-bar shield menu, free): it finds Claude Code, Codex, Cursor, GitHub Copilot CLI, Gemini CLI and OpenCode on your machine, ticks the ones without PasteShield, and installs the agent hooks for you or for this project in a terminal you can watch. It keeps your other hooks, and **Remove** takes out only PasteShield's entries.

- **What the agent reads** (file reads, shell and MCP tool output) reaches the model with placeholders such as `<OPENAI_KEY_1>`.
- **What the agent writes** (file edits) gets your real values back, so files on disk stay correct; shell commands are not restored unless you pass `--restore-shell`.
- **Prompts with a secret** are stopped with a masked copy to send instead (Claude Code, Cursor, Gemini CLI, Codex); Copilot CLI and OpenCode mask the prompt itself.
- **Codex** runs new hooks only after you trust them in `/hooks`; **OpenCode** loads the plugin after a restart.

The hooks need Node.js 16 or later. They are the same as `pasteshield hook install --claude|--codex|--cursor|--copilot|--gemini|--opencode [--project]` from the [command-line tool](https://github.com/963239327/pasteshield-secret-sanitizer#protect-ai-coding-agents-claude-code--cursor--codex--opencode). The placeholder map stays on your machine and is deleted when the session ends.

---

## How Reversible AI Sanitization Works

1. **Copy Sanitized for AI (`Cmd+Alt+C` / `Ctrl+Alt+C`)**
   Highlight `.env` files, stack traces, Kubernetes configs, or application code:
   ```dotenv
   OPENAI_API_KEY=sk-proj-9a8b7c6d5e4f3g2h1i0j9k8l7m6n5o4p
   DATABASE_URL="postgresql://svc_app:Pr0dP4ss!@10.24.8.15:5432/orders"
   ```
   PasteShield copies clean, LLM-friendly context to your clipboard while vaulting real values strictly in local process memory:
   ```dotenv
   OPENAI_API_KEY=<OPENAI_KEY_1>
   DATABASE_URL="<DB_URI_1>"
   ```

2. **Ask Any AI Assistant Safely**
   ChatGPT, Claude, DeepSeek, or Cursor sees exact variable types and cross-file equality (`<OPENAI_KEY_1>` in file A == `<OPENAI_KEY_1>` in file B) without ever seeing a single byte of your secrets.

3. **Restore Original Values in 1 Click (`Cmd+Alt+R` / `Ctrl+Alt+R`)**
   Copy the AI's refactored code containing `<OPENAI_KEY_1>` and `<DB_URI_1>`, trigger **PasteShield: Restore Original Values from Clipboard / Selection**, and your real credentials are restored locally with zero manual editing.

   ![PasteShield in VS Code: an AI reply that uses placeholders such as OPENAI_KEY_1 on the left and, on the right, the same reply after Restore with the real values back](https://raw.githubusercontent.com/963239327/pasteshield-secret-sanitizer/main/assets/editor-restore-reply.png)

---

## 14 Built-In Secret & PII Detectors (Free Forever)

| Placeholder Token | Detected Credentials & Patterns |
| :--- | :--- |
| `<OPENAI_KEY_N>` | OpenAI (`sk-...`, `sk-proj-...`, `sk-svcacct-...`) & Anthropic (`sk-ant-...`) keys |
| `<AWS_ACCESS_KEY_N>` | AWS IAM Access Key IDs (`AKIA...`, `ASIA...`, `ABIA...`, `ACCA...`) |
| `<GITHUB_TOKEN_N>` | GitHub Classic PATs (`ghp_...`), OAuth/App tokens (`gho_`, `ghu_`, `ghs_`, `ghr_`), Fine-Grained (`github_pat_...`) |
| `<BEARER_JWT_N>` | 3-part signed JWTs (`eyJ...`) and `Authorization: Bearer <token>` headers |
| `<AZURE_CONN_STR_N>` | Azure Storage, Service Bus, Cosmos DB, IoT Hub & Azure SQL connection strings |
| `<DB_URI_N>` | PostgreSQL, MySQL, MariaDB, MongoDB, Redis, AMQP & ClickHouse URIs with embedded credentials (also `redis://:password@host`) |
| `<URL_PASSWORD_N>` | The password in any other URL (`https://user:password@host`, git, FTP, proxies); the user and host stay readable |
| `<HTTP_AUTH_N>` | HTTP credentials under any `Authorization` scheme (`Basic …`, `token …`, `SSWS …`, `Bot …`, `key=…`) & `curl -u user:password` passwords |
| `<CLI_PASSWORD_N>` | Passwords given on the command line (`mysql -pPASS`, `docker`/`podman`/`helm registry login -p`, `sshpass -p`, `mongosh -p`, `redis-cli -a`, `smbclient -U user%pass`, `az login -p`, `gh secret set --body`, `az keyvault secret set --value`, any command's `--password`/`--token`/`--api-key`/`--client-secret` flag, `sqlplus user/pass`, `chpasswd`), `.netrc` `password` entries & router and server configs (Cisco, Juniper, SNMP, RADIUS, `requirepass`, PPP secrets); `$VAR`, `--password-stdin` and port mappings stay |
| `<WEBHOOK_URL_N>` | Slack (`hooks.slack.com/services/…`, workflows, triggers), Discord, Microsoft Teams (`*.webhook.office.com`) & Google Chat webhook URLs; the host and path prefix stay readable |
| `<PRIVATE_KEY_BLOCK_N>` | Multi-line PEM, RSA, EC, OpenSSH & PGP `BEGIN ... PRIVATE KEY` blocks |
| `<INTERNAL_IP_N>` | RFC1918 (`10.x`, `172.16-31.x`, `192.168.x`) & Tailscale/CGNAT (`100.64-127.x`) private IPv4s |
| `<EMAIL_N>` | Internal & customer email addresses |
| `<CARD_NUMBER_N>`, `<IBAN_N>`, `<SSN_N>` | Payment card numbers, IBANs and US Social Security numbers, each checked by its checksum or number ranges so order ids and timestamps stay readable; turn off with the `pasteshield.redactPersonalData` setting, `--no-personal-data` or `"redactPersonalData": false` in `.pasteshield.json` |
| `<PHONE_N>` | Phone numbers in `+44 20 7946 0958` or `(212) 555-0199` form; off by default, turn on with the `pasteshield.redactPhones` setting, `--phones` or `"redactPhones": true` in `.pasteshield.json` |
| `<ENV_SECRET_N>` | `.env` / YAML / JSON secret assignments (`*_SECRET`, `*_PASSWORD`, `*_PASS`, `*_TOKEN`, `*_API_KEY`, `passphrase`), XML config (`<password>…</password>`, `<add key="ApiKey" value="…"/>`), passwords written in prose (`the password is …`, `Password for root is: …`, `use password …`), login pairs (`login: admin / …`), passwords passed by position (`auth=("user", "…")`), session cookies, stored password hashes (`/etc/shadow`, `.htpasswd`, bcrypt, argon2), multipart form fields, registry credentials (`.npmrc` `//host/:_authToken=` / `_auth=` / `_password=`, Yarn `npmAuthIdent`, Composer `auth.json`), secret variables set without `=` (fish `set -gx`, `setenv`, `setx`, `aws configure set`, `setProperty`/`Setenv("…", "…")`), `kubectl --from-literal=password=`, connection-string `Password=`, `X-API-Key:` headers and `?api_key=` / `&sig=` URL parameters + standalone tokens from Stripe, Slack, Google API, SendGrid, npm, PyPI, GitLab, Hugging Face, Groq, xAI, Replicate, Perplexity, Shopify, DigitalOcean, Linear, Notion, Supabase, Doppler, Sentry (tokens & DSNs), Twilio, Telegram, Discord, Mailgun, Atlassian, Databricks, Postman, Google OAuth, HashiCorp Vault, Terraform Cloud, Pulumi, Docker Hub, Fly.io, Heroku, Netlify, Azure client secrets, Amazon Bedrock, PlanetScale, Vercel Blob, Buildkite, CircleCI, RubyGems, Snyk, Grafana, New Relic, Dynatrace, PostHog, NVIDIA, Tavily, LangSmith, Firecrawl, ElevenLabs, Square, Facebook, Airtable, Asana, Figma, Contentful, Resend, Mapbox, 1Password & age + **random-looking keys with no known prefix** (20+ characters in a quoted string or after `name=` / `name:` / a header; hashes, digests, UUIDs, lockfile lines and identifiers stay readable; turn off with the `pasteshield.entropyDetection` setting, `--no-entropy` or `"entropy": false` in `.pasteshield.json`) |

---

## Commands & Keyboard Shortcuts

| Command | macOS | Windows / Linux | Tier |
| :--- | :--- | :--- | :--- |
| `PasteShield: Copy Sanitized Selection for AI` | `Cmd+Alt+C` | `Ctrl+Alt+C` | Free |
| `PasteShield: Sanitize Clipboard for AI` (text copied from a terminal, browser or log; no editor needed; also first in the status-bar shield menu) | `Cmd+Shift+Alt+V` | `Ctrl+Shift+Alt+V` | Free |
| `PasteShield: Sanitize Current Editor` (asks before rewriting the whole file) | Palette / context menu | Palette / context menu | Free |
| `PasteShield: Restore Original Values from Clipboard / Selection` | `Cmd+Alt+R` | `Ctrl+Alt+R` | Free |
| `PasteShield: Restore Placeholders from Session Vault` | Command Palette | Command Palette | Free |
| `PasteShield: Export Multi-File Sanitized AI Markdown Context Pack` | Explorer / Palette | Explorer / Palette | **Pro** |
| `PasteShield: Scan Workspace / Git Diff for Secret Leaks` | Command Palette | Command Palette | Free preview · **Pro** report |
| `PasteShield: Check MCP Configs for Exposed Keys` | Command Palette / shield menu | Command Palette / shield menu | Free |
| `PasteShield: Protect AI Coding Agents` (installs or removes the agent hooks for Claude Code, Codex, Cursor, Copilot CLI, Gemini CLI and OpenCode) | Command Palette / shield menu | Command Palette / shield menu | Free |
| `PasteShield: Toggle Hide Secrets on Screen` (also in the shield menu) | Command Palette / shield menu | Command Palette / shield menu | Free |
| `PasteShield: Activate Pro License Key` | Command Palette | Command Palette | **Pro** |
| `PasteShield: Protect AI Chats in Your Browser` (opens the free browser extension's store page; also the last Get Started step) | Command Palette | Command Palette | Free |

**`@pasteshield` in Copilot Chat** (VS Code 1.90+ with GitHub Copilot; Free): ask `@pasteshield why does this fail? #file:.env` and your question, attached files, selections and earlier turns go to the model you picked with secrets replaced by placeholders (`<OPENAI_KEY_1>`). The reply streams back with your real values already restored, so no copy, paste or Restore step; **Copy reply with placeholders** under it gives the shareable version. `/fix` asks for corrected code (Apply writes your real values), `/scan` lists the secrets found, masked, without calling a model; `pasteshield.chat.restoreReplies` keeps placeholders in the chat view instead. Editors without VS Code's chat API (Cursor, Windsurf) use the commands above or the MCP server.

---

## Hide Secrets on Screen (Free)

![PasteShield in VS Code: a .env file and an appsettings.json side by side, with every fake secret value drawn as dots while the key names, the port and the log level stay readable](https://raw.githubusercontent.com/963239327/pasteshield-secret-sanitizer/main/assets/editor-hide-on-screen.png)

Streaming, recording a demo or sharing your screen? When a `.env*`, `.npmrc`, `.pypirc`, `credentials`, `*.tfvars`, `secrets*.yaml`/`.json`, `appsettings*.json` or `docker-compose*.yml` file is open, PasteShield draws each secret value as `••••••••` in the editor, using the same 14 detectors as copy and paste masking, so a database URL, a PEM key or a token in YAML is hidden too, not just `KEY=value` lines. Your file is not changed. Turn it off with **PasteShield: Toggle Hide Secrets on Screen** or the `pasteshield.hideOnScreen.enabled` setting; `pasteshield.hideOnScreen.allFiles` also covers every other file.

**What it does not cover:** VS Code shows file text in places an extension cannot paint over. Before you share your screen, close or avoid the Search view, diff and Source Control views, hovers, the Find widget, Outline and breadcrumbs, sticky scroll, the minimap, inline AI suggestions and the terminal. Text can also show for a moment in three cases: before PasteShield starts after VS Code opens, when you open a file or switch tabs, and while you type a new value (until about 0.2 seconds after you stop). Do not type or paste a new secret while you share your screen. Only the places PasteShield detects are hidden: the same text elsewhere in the file, such as a service name equal to a password, stays visible. In Restricted Mode (a folder you have not trusted) PasteShield does not run, so nothing is hidden.

---

## MCP Security: Find API Keys in Your MCP Configs (Free)

MCP server keys often sit as plain text in `mcp.json`, where any tool or AI agent that reads the file gets them. **PasteShield: Check MCP Configs for Exposed Keys** reads the MCP config files of VS Code (workspace `.vscode/mcp.json` and your user profile), Cursor, Windsurf, Claude Desktop, Claude Code, Gemini CLI and Codex on macOS, Windows and Linux, and lists every key in a server's `env`, `headers`, `args` or URL with its file, line and a masked preview. One click moves VS Code keys to `${input:…}` prompts kept in secure storage and Cursor keys to `${env:NAME}`; each fix shows the change first and keeps a backup, which for a project config goes to the extension's own storage, outside the project, so it never ends up in git. Opening or saving an MCP config with a plain-text key warns you once. Everything runs locally.

---

## PasteShield Pro ($9 One-Time, Lifetime Gumroad License)

Upgrade once with a lifetime Gumroad license key (from PasteShield Pro or the CraftLeaf All-Access Pass) — **zero monthly subscriptions**:

- **Custom Regex & Company Domain Rules (`pasteshield.companyDomains` / `pasteshield.customPatterns`)**: Automatically redact internal hostnames (`*.corp.acme.internal` -> `<COMPANY_DOMAIN_1>`), Jira/Linear project codes, customer IDs, or proprietary token formats. The same key turns these rules on in the PasteShield browser extension for AI chat pages.
- **Multi-File Sanitized AI Markdown Context Pack**: Bundle all open editor tabs or any Explorer folder into one LLM-ready Markdown prompt where shared secrets receive identical cross-file placeholders.
- **Workspace & Git Diff Secret Leak Audit Report**: Scan uncommitted `git diff` lines or your entire workspace and generate a masked severity audit table before pushing commits. Free users can run the same scan and see how many secrets were found and in which files.

Live Interactive Browser Playground & Pro Keys: [https://963239327.github.io/craftleaf-studio/extensions/pasteshield/](https://963239327.github.io/craftleaf-studio/extensions/pasteshield/)

![PasteShield in the browser playground: a .env file, the same text with placeholders such as OPENAI_KEY_1 for the AI, and the AI reply with the real values restored](https://raw.githubusercontent.com/963239327/pasteshield-secret-sanitizer/main/assets/demo-sanitize-restore.png)

---

## Zero-Trust Security Architecture

- **Zero Runtime Dependencies**: Pure auditable JavaScript (`extension.js` + `sanitizer-core.js`). No `node_modules` supply-chain surface.
- **100% Local Secret Vault**: Your code, `.env` values, and placeholder mappings stay on your machine and are NEVER transmitted anywhere (only your Gumroad license string is verified when activating Pro). By default the mappings live only in the extension host's memory and vanish on reload.
- **Optional Keychain Vault (`pasteshield.persistVault`)**: Turn it on (or answer **Yes** when Restore meets placeholders from an earlier session) and the mappings are also kept in your OS keychain through VS Code's SecretStorage, per workspace, so `<OPENAI_KEY_1>` in yesterday's AI chat still restores after a restart. Saved mappings expire after `pasteshield.persistVaultHours` (default 24); **Clear Session Vault** or turning the setting off deletes them. Never written to settings, files or the network.
- **One rating ask, no telemetry**: after your 3rd successful Restore, or once PasteShield has protected 5 secrets (not on the day you install it), it asks once whether you would rate it (Rate, Later, Never; Later asks once more after 20 more restores or protected secrets). It comes before any Pro offer. Turn it off with `pasteshield.ratingPrompt`.

---

## More from CraftLeaf Studio

Local-only browser extensions (free to install) for the same AI workflow:

- **PasteShield for AI chat pages**: masks keys, tokens and passwords as you paste into AI chats in the browser, then shows the real values in replies on your screen only; your Pro key adds the same company-domain and custom rules. [Chrome](https://chromewebstore.google.com/detail/ijnbemfmajeojenchanlfcjkgoaidnde?utm_source=pasteshield&utm_medium=listing&utm_campaign=cross-promo-1) · [Edge](https://microsoftedge.microsoft.com/addons/detail/ffeejigoapcghpmgmenjmkgomhljignc?utm_source=pasteshield&utm_medium=listing&utm_campaign=cross-promo-1)

- **CleanPrint**: save ChatGPT, Claude, Gemini and other AI chats as clean PDFs or Markdown, entirely in your browser. [Edge](https://microsoftedge.microsoft.com/addons/detail/niahhcohdbfbndndfabaffkojngfldag?utm_source=pasteshield&utm_medium=listing&utm_campaign=cross-promo-1) · [Firefox](https://addons.mozilla.org/firefox/addon/cleanprint-ai-chat-to-pdf/?utm_source=pasteshield&utm_medium=listing&utm_campaign=cross-promo-1)
- **RedacStep**: record step-by-step guides and bug repros that blur secrets and personal data automatically before you share them. [Chrome](https://chromewebstore.google.com/detail/kekhhpfhpfeebkhojokobdgbkimhaodl?utm_source=pasteshield&utm_medium=listing&utm_campaign=cross-promo-1) · [Edge](https://microsoftedge.microsoft.com/addons/detail/eigafpcdhbokogadklgabhilfkhhjahp?utm_source=pasteshield&utm_medium=listing&utm_campaign=cross-promo-1)
