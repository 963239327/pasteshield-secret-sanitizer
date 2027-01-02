# Changelog

All notable changes to **PasteShield — Redact API Keys & .env Secrets for AI** will be documented in this file.

## [Unreleased]

### Fixed
- **An old reply no longer shows a newer key after a reload** (browser extension): placeholder numbers started at 1 on every page load, so a reply from before the reload could show, and copy, the key you pasted last. Each page load now starts at a random six-digit number, for example `<OPENAI_KEY_482130>` ([#175](https://github.com/963239327/pasteshield-secret-sanitizer/issues/175))
- **Passwords in tables are masked**: a password column in CSV, TSV, `psql` and `mysql` output, Markdown tables or printed Python and JSON rows was left as it was, and `pasteshield scan` said CLEAN. The column header now counts as the name of every value below it. Wi-Fi keys shown by Windows `netsh` are masked too, and the agent hooks mask the output of commands that print one bare password: `security find-generic-password -w`, `nmcli -g …psk` and `secret-tool lookup` ([#181](https://github.com/963239327/pasteshield-secret-sanitizer/issues/181))
- **Passwords in database dumps are masked**: `INSERT INTO users (id, password) VALUES …`, the `COPY … FROM stdin` rows `pg_dump` writes, `| admin_password | value |` table rows, and columns aligned with spaces such as a printed DataFrame ([#182](https://github.com/963239327/pasteshield-secret-sanitizer/issues/182))
- **Tokens from 40 more services are masked**: Google OAuth, HashiCorp Vault, Terraform Cloud, Docker Hub, Fly.io, Heroku, Netlify, Azure client secrets, Amazon Bedrock, Buildkite, CircleCI, Grafana, New Relic, NVIDIA, Slack app tokens, Square, Facebook, Airtable, Figma, Resend, 1Password and others, also when the token stands alone in a sentence or a log line ([#184](https://github.com/963239327/pasteshield-secret-sanitizer/issues/184))
- **Passwords passed to a function by position are masked**: `auth=("user", "…")`, `smtp.login`, `HTTPBasicAuth`, `DriverManager.getConnection`, `new PDO`, `new mysqli`, `NetworkCredential`, `SetBasicAuth`, Go `user:…@tcp(…)` connection strings, and browser tests that type into a password field with Playwright, Cypress or Selenium ([#185](https://github.com/963239327/pasteshield-secret-sanitizer/issues/185))
- **Logins written as a pair are masked**: `login: admin / …`, `creds: admin:…`, `user/pass: admin/…`, `账号密码：admin / …` and `登录信息 admin/…`; the user name stays readable ([#186](https://github.com/963239327/pasteshield-secret-sanitizer/issues/186))
- **Session cookies are masked**: `connect.sid`, `JSESSIONID`, `wordpress_logged_in_…`, `.AspNetCore…`, `sid` and other sign-in cookies in `Cookie` and `Set-Cookie` headers, `curl -b`, HAR files, browser cookie exports and `cookies.txt`. Preference and analytics cookies stay readable ([#187](https://github.com/963239327/pasteshield-secret-sanitizer/issues/187))
- **Passwords in router, server and account files are masked**: Cisco and Juniper configs, SNMP communities, RADIUS keys, `/etc/shadow` and `.htpasswd` hashes, bcrypt and argon2 hashes, PPP secrets, `sqlplus user/…`, `echo "user:…" | chpasswd`, multipart form fields and SMTP logins ([#188](https://github.com/963239327/pasteshield-secret-sanitizer/issues/188))
- **Restore gives back a token on a line that starts with `user`**: `user token ghp_…` was read as a Redis user rule, so Restore returned `<GITHUB_TOKEN_1>` instead of the token. Text such as `user guide <https://…>` is no longer masked as a password, and a Redis password that contains `<` or `>` is now masked to its end ([#196](https://github.com/963239327/pasteshield-secret-sanitizer/issues/196))
- **A Context Pack names the files it left out** (Pro): files over 256 KB, files that cannot be read and everything after the first 60 files of a folder were dropped without a word. The message and the pack now list them, and the file picker says when it shows only the first 200 files ([#206](https://github.com/963239327/pasteshield-secret-sanitizer/issues/206))
- **A typo no longer turns your rules off without a word**: with a stray comma in `.pasteshield.json`, or a custom pattern that is not a valid expression, the rules were skipped, and `pasteshield scan` and the pre-commit gate said CLEAN. The command line, the editor, the MCP server and the browser settings now name each rule that is not applied, and a scan with such a rule and no findings ends with INCOMPLETE and exit code 1 ([#207](https://github.com/963239327/pasteshield-secret-sanitizer/issues/207))
- **Secrets typed at a prompt are masked**: `AWS Secret Access Key [None]: …` from `aws configure`, `Password (again): …`, `Password for user admin: …`, the Git and `sudo` prompts, and lines such as `? Password …` that command-line wizards leave behind ([#208](https://github.com/963239327/pasteshield-secret-sanitizer/issues/208))
- **A leak scan names what it did not read**: lines over 4,000 characters, big files and files past the limit were skipped, and the scan still said CLEAN. Every line is now read, the size and file limits are higher, a file you name in `pasteshield scan` is read at any size, and anything left out is listed ([#190](https://github.com/963239327/pasteshield-secret-sanitizer/issues/190))
- **Secrets in `grep`, `cat -n` and container log output are masked**: a prefix such as `.env:3:` or `web-1  |` hid `DB_PASSWORD=…` from the rules. This covers `grep`, `rg`, `git grep`, Docker Compose and `kubectl` prefixes ([#191](https://github.com/963239327/pasteshield-secret-sanitizer/issues/191))
- **Passwords after a bold or spaced label are masked**: `**Password:** …`, `<b>Password</b>: …`, `API Key: …` and `**密码：** …` ([#192](https://github.com/963239327/pasteshield-secret-sanitizer/issues/192))
- **Signing secrets typed into code are masked**: the secret in `jwt.sign`, `createHmac`, `cookieParser`, `hmac.new`, `SignedString` and similar calls in Node, Python, Go, Java, C#, PHP and Ruby ([#193](https://github.com/963239327/pasteshield-secret-sanitizer/issues/193))
- **Secrets inside a nested value are masked**: `terraform output -json`, and ARM and CloudFormation parameters, where the name holds an object with a `value` or `default` ([#194](https://github.com/963239327/pasteshield-secret-sanitizer/issues/194))
- **Coloured terminal output is masked**: a colour code next to a token, or between a name and its value, hid the secret. The colours stay in the text ([#200](https://github.com/963239327/pasteshield-secret-sanitizer/issues/200))
- **Labels in more languages are read**: `密钥：…`, `访问令牌：…`, `Passwort: …`, `Contraseña: …`, `パスワード: …` and others, also with a full-width colon ([#201](https://github.com/963239327/pasteshield-secret-sanitizer/issues/201))
- **A secret on the line after its name is masked**: a value below a `Password` heading, a string on the line after `password =`, and a shell flag whose value is on the next line ([#202](https://github.com/963239327/pasteshield-secret-sanitizer/issues/202))
- **A private key that is cut off is masked**: `head -12 server.key` or a cut log has no END line, so the key was left as it was ([#203](https://github.com/963239327/pasteshield-secret-sanitizer/issues/203))
- **Wallet secrets are masked**: seed phrases after names such as `MNEMONIC`, and private keys in `new ethers.Wallet(…)`, Hardhat `accounts: […]` and `--private-key` ([#204](https://github.com/963239327/pasteshield-secret-sanitizer/issues/204))
- **Every value of a Kubernetes Secret is masked**, whatever its key is called, in YAML and JSON. Registry logins in `.dockerconfigjson` and values in `kubectl create secret … --from-literal` are masked too ([#209](https://github.com/963239327/pasteshield-secret-sanitizer/issues/209))
- **Passwords in more commands are masked**: `curl --proxy-user`, `xfreerdp /p:`, `mysqladmin … password`, `nmcli`, `wpa_passphrase`, `evil-winrm`, Impacket logins and `WiFi.begin` ([#210](https://github.com/963239327/pasteshield-secret-sanitizer/issues/210))
- **Passwords in debug dumps and more config files are masked**: PHP `print_r`, `var_dump` and `phpinfo`, `Info.plist`, Lua strings, pairs such as `("password", "…")` and URL-encoded JSON ([#211](https://github.com/963239327/pasteshield-secret-sanitizer/issues/211))
- **Restore finds placeholders that the AI escaped**: `&lt;ENV_SECRET_1&gt;` in XML, `%3CENV_SECRET_1%3E` in URLs and escaped underscores in Markdown now get the real value back. One that is not in the vault is listed as unresolved ([#212](https://github.com/963239327/pasteshield-secret-sanitizer/issues/212))
- **Keys and passwords given away in a sentence are masked**: "our stripe key is …", "use api key … for this", "the token … expired", "changed the password to …" and "log in as admin with …" ([#213](https://github.com/963239327/pasteshield-secret-sanitizer/issues/213))
- **Longer command-line flags are masked**: `--admin-password`, `--master-user-password`, `--bot-token`, `--jwt-secret` and any other flag that ends in a secret word, also in a JSON list of arguments ([#214](https://github.com/963239327/pasteshield-secret-sanitizer/issues/214))
- **A scan says which team rules it skipped**: without a valid Pro key, company domains and custom rules did not run, yet `pasteshield scan` and the pre-commit gate said CLEAN. They now list those rules, say INCOMPLETE and end with exit code 1, which stops the commit. The MCP server lists them too ([#215](https://github.com/963239327/pasteshield-secret-sanitizer/issues/215))
- **Passwords passed to hash and sign-up calls are masked**: `bcrypt.hash`, `argon2.hash`, `scryptSync`, `password_hash`, `Hash::make`, `generate_password_hash`, `create_user` and similar calls, and the auth token of a Twilio client ([#216](https://github.com/963239327/pasteshield-secret-sanitizer/issues/216))
- **Restore never fills an old placeholder with a later secret**: a file masked before a window reload, an MCP server restart or Clear Session Vault could get the value of a secret masked afterwards, with a message that it worked. Placeholder numbers in VS Code and over MCP now start at a random six digits (`<OPENAI_KEY_482130>`), so the old placeholder stays and PasteShield says its value is gone ([#218](https://github.com/963239327/pasteshield-secret-sanitizer/issues/218)).
- **The commit check no longer passes what it could not read**: git settings or `.gitattributes` could hide a changed file from `pasteshield pre-commit`, `scan --git-diff` and the editor's diff scan, and a git error counted as nothing staged. The check now stops the commit and says why, also when it runs outside a git checkout ([#219](https://github.com/963239327/pasteshield-secret-sanitizer/issues/219))
- **UTF-16 files are read**: files saved by Windows PowerShell `>` were skipped without a word. They are now masked, restored and scanned in their own encoding, and the browser extension masks them when you attach or drop one. A text file that still cannot be read is listed instead of called clean ([#220](https://github.com/963239327/pasteshield-secret-sanitizer/issues/220))
- **Secrets in more typed declarations are masked**: Android `buildConfigField`, Visual Basic `As String`, PL/SQL and Ada `:=`, C++ `name{"…"}` and Zig ([#221](https://github.com/963239327/pasteshield-secret-sanitizer/issues/221))
- **Passwords in unattended-install and server files are masked**: Windows `unattend.xml`, Kickstart `rootpw`, Debian preseed, cloud-init `chpasswd` and HAProxy `stats auth` and `insecure-password` ([#222](https://github.com/963239327/pasteshield-secret-sanitizer/issues/222))
- **Files that mix UTF-8 and UTF-16 are read**: lines added to a UTF-8 `.env` with `>>` in Windows PowerShell were garbled, so a password in them was called clean, committed and printed. Each line is now read in its own encoding, and the masked file is written as UTF-8 ([#224](https://github.com/963239327/pasteshield-secret-sanitizer/issues/224))

## [1.2.31] - 2026-12-30

### Fixed
- **Passwords in Kubernetes, ECS, Terraform and CloudFormation settings are masked**: a `name: DB_PASSWORD` line followed by `value: …`, in YAML, JSON, HCL and XML, used to go out in clear and `pasteshield scan` said CLEAN ([#171](https://github.com/963239327/pasteshield-secret-sanitizer/issues/171))
- **Passwords that hold `#`, a comma, `;` or braces are masked whole**: with `DB_PASSWORD=abc#Horse88` the part after the `#` used to stay readable ([#172](https://github.com/963239327/pasteshield-secret-sanitizer/issues/172))
- **More password names are recognised**: `dbPass`, `smtpPass`, `DB_PW`, `DB_CREDENTIALS`, `passcode`, `JWT_KEY`, Laravel `APP_KEY=base64:…` and the Chinese labels `密码`, `密碼` and `口令` ([#173](https://github.com/963239327/pasteshield-secret-sanitizer/issues/173))
- **Passwords that start with `$` or `/` are masked**: they used to be taken for a shell variable or a path ([#174](https://github.com/963239327/pasteshield-secret-sanitizer/issues/174))
- **Large log files of unknown type are held back** (browser extension): `nohup.out`, `app.log.1` or `catalina.out` over 5 MB used to be attached unchecked and without a notice ([#148](https://github.com/963239327/pasteshield-secret-sanitizer/issues/148))

### Changed
- **The store page shows PasteShield at work**: a short picture of Copy Sanitized and Restore in VS Code ([#170](https://github.com/963239327/pasteshield-secret-sanitizer/issues/170))

## [1.2.30] - 2026-12-29

### Fixed
- **Secrets behind a quoted or indexed key are masked**: `os.environ["DB_PASSWORD"] = "…"`, PHP `$config['password'] = '…'` and `'password' => '…'`, Ruby `:password => "…"`; they used to go out in clear ([#163](https://github.com/963239327/pasteshield-secret-sanitizer/issues/163))
- **Secrets in typed declarations and prefixed strings are masked**: Python `password: str = "…"` and `b"…"`, TypeScript `let apiKey: string = "…"`, C `char password[] = "…"`, C# `@"…"`, and values that hold a quote ([#164](https://github.com/963239327/pasteshield-secret-sanitizer/issues/164))
- **Secrets written as a fallback or a default are masked**: `process.env.API_KEY || "…"`, `${DB_PASSWORD:-…}` in shell scripts and Compose files, and Logstash `password => "…"` ([#165](https://github.com/963239327/pasteshield-secret-sanitizer/issues/165))
- **Replies show the real values again once PasteShield's own notice closes** (browser extension): a value the notice covered used to stay a placeholder ([#169](https://github.com/963239327/pasteshield-secret-sanitizer/issues/169))
- **Text with very long runs of spaces or dots no longer freezes masking**: 300 KB of them now takes well under a second ([#166](https://github.com/963239327/pasteshield-secret-sanitizer/issues/166))

### Changed
- **The Marketplace and Open VSX page says where the publisher is verified**: on Open VSX, not on the VS Code Marketplace ([#167](https://github.com/963239327/pasteshield-secret-sanitizer/issues/167))

## [1.2.29] - 2026-12-28

### Fixed
- **Private keys in PGP and PuTTY format are masked**: `BEGIN PGP PRIVATE KEY BLOCK` and `.ppk` keys used to go out in clear. `pasteshield scan`, the pre-commit check and the Pro audit report now also report keys that span several lines, PEM keys included ([#157](https://github.com/963239327/pasteshield-secret-sanitizer/issues/157))
- **YAML passwords behind an anchor, a tag or a block scalar are masked**: `password: &db value`, `!!str value` and `|` / `>-` blocks; with an anchor, the anchor name used to be masked instead of the password ([#156](https://github.com/963239327/pasteshield-secret-sanitizer/issues/156))
- **Passwords in SQL statements are masked**: `CREATE USER … IDENTIFIED BY`, `SET PASSWORD` and PostgreSQL `CREATE ROLE … PASSWORD` ([#155](https://github.com/963239327/pasteshield-secret-sanitizer/issues/155))
- **Secrets passed to a function are masked**: `define('DB_PASSWORD', '…')` and the keys and salts in `wp-config.php`, `config.set(…)`, `ENV.fetch(…)`, `??=` / `||=` defaults and Dockerfile `ENV NAME value` ([#154](https://github.com/963239327/pasteshield-secret-sanitizer/issues/154))
- **Secrets written without `=` or `:` are masked**: Gradle `storePassword "…"`, Groovy, nginx and Apache directives, and Makefile `?=`, `:=` and `+=` ([#158](https://github.com/963239327/pasteshield-secret-sanitizer/issues/158))
- **PowerShell and Windows command-line passwords are masked**: `ConvertTo-SecureString`, `-Password "…"`, `cmdkey /pass:`, `psexec -p` and `rabbitmqctl add_user` ([#159](https://github.com/963239327/pasteshield-secret-sanitizer/issues/159))
- **Redis passwords are masked**: `requirepass` and `masterauth` in `redis.conf`, `--requirepass` in Docker Compose, Sentinel and ACL users ([#153](https://github.com/963239327/pasteshield-secret-sanitizer/issues/153))

### Changed
- **The browser extension's privacy policy explains every permission**, including access to the sites you add yourself ([#160](https://github.com/963239327/pasteshield-secret-sanitizer/issues/160))

## [1.2.28] - 2026-12-27

### Fixed
- **MCP config fix keeps project backups out of the project** (VS Code extension): the backup of a fixed `.vscode/mcp.json` or `.cursor/mcp.json` now goes to the extension's own storage (readable only by you) instead of a `.bak` beside it that `.gitignore` didn't cover; Show Backup and Delete Backup buttons; the check reports `.bak` copies that earlier versions left ([#150](https://github.com/963239327/pasteshield-secret-sanitizer/issues/150))
- **Big text files are no longer sent unmasked** (browser extension): a text file over 5 MB, too large to check, used to be attached, dropped or pasted silently; PasteShield now holds it back and explains, with Attach unchecked ([#148](https://github.com/963239327/pasteshield-secret-sanitizer/issues/148))
- **Codex prompts that mention a file with `@` are no longer stopped** unless the prompt text itself holds a secret: 1.2.26 checked those files as Gemini CLI would and told Codex users to ask Gemini; Codex only inserts the path, and PasteShield masks the file when Codex reads it ([#141](https://github.com/963239327/pasteshield-secret-sanitizer/issues/141))
- **The Command Palette shows each command as "PasteShield: …" once**, not "PasteShield: PasteShield: …" ([#143](https://github.com/963239327/pasteshield-secret-sanitizer/issues/143))
- **Masked files from a folder upload keep their folder path** (browser extension), so `proj/.env` no longer reaches the page as a stray top-level `.env` ([#149](https://github.com/963239327/pasteshield-secret-sanitizer/issues/149))
- **Gemini CLI: `@` a folder with a very large file no longer stops every prompt**: files over 20 MB (Gemini never sends those) are skipped; files of 2 GB or more used to fail with `ERR_FS_FILE_TOO_LARGE` ([#142](https://github.com/963239327/pasteshield-secret-sanitizer/issues/142))

### Changed
- **The Marketplace and Open VSX page shows PasteShield in VS Code**: a `.env` next to the masked copy for the AI, and an AI reply with the real values restored ([#147](https://github.com/963239327/pasteshield-secret-sanitizer/issues/147))
- **Teammates get VS Code's recommended-extension prompt**: team setup (`init-policy`, project agent hooks, *Init Team Policy*) adds PasteShield to `.vscode/extensions.json`; `--no-editor-recommendation` skips it ([#146](https://github.com/963239327/pasteshield-secret-sanitizer/issues/146))
- **The CLI points VS Code users to the Marketplace and Open VSX**: `--help`, `demo` and the README link the stores instead of a `.vsix` download, so the extension updates itself ([#144](https://github.com/963239327/pasteshield-secret-sanitizer/issues/144))
- **The browser extension's welcome page links the editor extension** on the VS Code Marketplace and Open VSX ([#145](https://github.com/963239327/pasteshield-secret-sanitizer/issues/145))

## [1.2.27] - 2026-12-26

### Fixed
- **Agent hooks no longer let a prompt through when a file cannot be read** (Claude Code, Codex and Gemini CLI): since 1.2.26, one unreadable file or folder in the project (a Docker volume, for example) made the `@` check crash, and the agent then sent the prompt with the pasted key in clear. Unreadable files and folders are now skipped, since the agent cannot send them either, and any other failure stops the prompt instead of letting it through ([#140](https://github.com/963239327/pasteshield-secret-sanitizer/issues/140))

## [1.2.26] - 2026-12-26

### Fixed
- **Claude Code: files you reference with `@` are checked** (agent hooks and Claude Code plugin): Claude Code puts an `@.env` file into the conversation without a tool call, so no tool hook could mask it and the real keys reached the model. PasteShield now checks every `@` file when you submit and stops the prompt if one holds secrets, naming the file and the kinds of secret, never the values; ask Claude to read the file instead, or set `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` in your user settings ([#138](https://github.com/963239327/pasteshield-secret-sanitizer/issues/138))
- **Gemini CLI: files and folders you reference with `@` are checked** (agent hooks and Gemini extension): Gemini CLI reads them outside its tool hooks, so the real keys reached the model. A prompt whose `@` files hold secrets is now stopped, naming the files and the kinds of secret, never the values; ask Gemini to read the file instead ([#139](https://github.com/963239327/pasteshield-secret-sanitizer/issues/139))

## [1.2.25] - 2026-12-26

### Fixed
- **Names and words to mask no longer un-mask secrets** (browser extension): a listed name inside a password or token (`DB_PASSWORD=phoenix-…`) used to leave the rest of the value in clear; names, Pro custom rules and company domains now run after every secret rule, so a list only ever adds masking ([#137](https://github.com/963239327/pasteshield-secret-sanitizer/issues/137))

### Changed
- **Easier to find in the editor marketplaces**: the listing now says it masks PII (emails, card numbers, IBANs), with the keywords `pii`, `personal data`, `dlp` and `data loss prevention` ([#135](https://github.com/963239327/pasteshield-secret-sanitizer/issues/135))

## [1.2.24] - 2026-12-25

### Added
- **Names and words to mask** (browser extension): list client, colleague or project names in the settings and PasteShield masks them as `<NAME_1>`, `<NAME_2>`… when you paste into an AI chat, whole words only and ignoring case; 3 entries free, unlimited with Pro ([#129](https://github.com/963239327/pasteshield-secret-sanitizer/issues/129))
- **Try it without a real key** (browser extension): the welcome page offers a sample `.env` with fake keys to copy, plus links to the protected chats, so your first masked paste needs no real secret ([#132](https://github.com/963239327/pasteshield-secret-sanitizer/issues/132))
- **Find API keys in your MCP configs** (VS Code extension, free): *PasteShield: Check MCP Configs for Exposed Keys* lists every key written as plain text in the MCP configs of VS Code, Cursor, Windsurf, Claude Desktop, Claude Code, Gemini CLI and Codex, masked, and moves VS Code keys to secure `${input:…}` prompts and Cursor keys to `${env:NAME}` in one click, after showing the change and keeping a `.bak` copy ([#133](https://github.com/963239327/pasteshield-secret-sanitizer/issues/133))
- **Protect AI coding agents from the editor** (VS Code extension, free): *PasteShield: Protect AI Coding Agents* finds Claude Code, Codex, Cursor, Copilot CLI, Gemini CLI and OpenCode and installs or removes PasteShield's agent hooks for you or the project in a terminal you can watch, keeping your other hooks ([#134](https://github.com/963239327/pasteshield-secret-sanitizer/issues/134))

### Changed
- **Easier to find in the browser stores**: the extension is now called "PasteShield: Mask API Keys, Secrets & PII in ChatGPT & AI Chats", and its store texts say which personal data (PII) it masks by default ([#130](https://github.com/963239327/pasteshield-secret-sanitizer/issues/130))

### Fixed
- **Switching masking off in the toolbar popup** no longer tells a free user to check their licence; the popup shows whether the tab is protected and owns the on/off switch ([#128](https://github.com/963239327/pasteshield-secret-sanitizer/issues/128))
- Store reviewer notes now describe the popup's Protect this site, which also starts PasteShield in that site's open tabs ([#127](https://github.com/963239327/pasteshield-secret-sanitizer/issues/127))
- CLI and MCP server: version bump only, no changes.

## [1.2.23] - 2026-12-24

### Added
- **A one-time rating request in the editor**: once PasteShield has protected 5 secrets (or after your 3rd Restore, never on the day you install it), it asks whether you would rate it on the Marketplace or Open VSX; Later asks once more, Never stops it, and only counts are stored ([#121](https://github.com/963239327/pasteshield-secret-sanitizer/issues/121))
- **Toolbar button** (browser extension, in its next store update): shows whether the current tab is protected, switches masking on or off and offers Protect this site ([#120](https://github.com/963239327/pasteshield-secret-sanitizer/issues/120))

### Changed
- **Easier to find in the editor marketplaces**: the extension is now listed as "PasteShield — Redact API Keys & .env Secrets for AI"; same extension, ID and settings ([#126](https://github.com/963239327/pasteshield-secret-sanitizer/issues/126))

## [1.2.22] - 2026-12-23

### Fixed
- **AI chat tabs that are already open when you install are protected at once** (browser extension): PasteShield now starts in ChatGPT, Claude and the other supported chat tabs you have open, so you no longer need to reload them; the welcome page says so, or asks you to reload a tab it could not reach. Chrome and Edge list the chat sites as host access for this ([#119](https://github.com/963239327/pasteshield-secret-sanitizer/issues/119))
- VS Code extension, CLI and MCP server: version bump only, no changes.

## [1.2.21] - 2026-12-22

### Added
- **Team: administrators can set and lock the browser extension's settings** and install a Team licence for everyone through Chrome, Edge or Firefox enterprise policy; locked settings show as managed, and turning off Paste original keeps every secret masked ([#109](https://github.com/963239327/pasteshield-secret-sanitizer/issues/109))
- **A one-time rating request** (browser extension): after your 5th masked paste, PasteShield asks once whether you would rate it in your browser's store; only a count is stored ([#108](https://github.com/963239327/pasteshield-secret-sanitizer/issues/108))

### Changed
- **Easier to find in the browser stores**: the extension is now called "PasteShield: Mask API Keys & Secrets in ChatGPT & AI Chats" and is listed under Privacy & Security on Chrome ([#107](https://github.com/963239327/pasteshield-secret-sanitizer/issues/107))

## [1.2.20] - 2026-12-21

### Fixed
- **Perplexity: a typed key is masked on a Send click** (browser extension): Perplexity's Send button, labelled Submit, is now checked like Enter ([#105](https://github.com/963239327/pasteshield-secret-sanitizer/issues/105))
- **Microsoft Copilot is protected again at copilot.com** (browser extension), where copilot.microsoft.com and Bing Chat now redirect. Chrome and Edge ask you once to allow the new address ([#104](https://github.com/963239327/pasteshield-secret-sanitizer/issues/104))
- **Paste original and Drop original stick at the next send** (browser extension): the key you chose to keep is no longer masked again when you press Enter or click Send; a new key added later is still checked ([#103](https://github.com/963239327/pasteshield-secret-sanitizer/issues/103))

## [1.2.19] - 2026-12-21

### Added
- **PasteShield for Chrome**: the browser extension is live on the [Chrome Web Store](https://chromewebstore.google.com/detail/ijnbemfmajeojenchanlfcjkgoaidnde); **PasteShield: Protect AI Chats in Your Browser** now offers Chrome and Edge ([#65](https://github.com/963239327/pasteshield-secret-sanitizer/issues/65))

### Fixed
- **A typed key is masked on a Send click right after the chat page opens** (browser extension): the chat box the page focuses on load is now checked too, and Send checks the chat box next to it rather than the last box you clicked ([#102](https://github.com/963239327/pasteshield-secret-sanitizer/issues/102))

## [1.2.18] - 2026-12-19

### Added
- **Protect OpenAI Codex CLI agents**: `pasteshield hook install --codex` masks secrets in what Codex reads (shell, patch and MCP output), restores them in the patches it writes and blocks prompts that contain secrets; the Codex plugin bundle includes these hooks ([#93](https://github.com/963239327/pasteshield-secret-sanitizer/issues/93))
- **Protect OpenCode agents**: `pasteshield hook install --opencode` adds a plugin that masks prompts, tool output and the history sent to the model, and restores real values in the files it writes ([#94](https://github.com/963239327/pasteshield-secret-sanitizer/issues/94))
- **Typed secrets are masked when you send** (browser extension): a key typed, dictated or autocompleted into the chat box is masked on Enter or Send; send again, or choose **Keep original** to send it as typed. Setting: "Check typed text when I send it", on by default ([#95](https://github.com/963239327/pasteshield-secret-sanitizer/issues/95))

### Fixed
- **Card numbers, IBANs and SSNs in CSV rows are masked**: a value followed by a comma no longer reaches the AI unmasked ([#96](https://github.com/963239327/pasteshield-secret-sanitizer/issues/96))
- **The paste notice no longer covers the chat's Send button** (browser extension): it sits above the message box and its Send button, so the first click after a masked paste sends ([#97](https://github.com/963239327/pasteshield-secret-sanitizer/issues/97))

## [1.2.17] - 2026-12-18

### Added
- **Card numbers, IBANs and US SSNs are masked by default**, phone numbers on request: settings `redactPersonalData` / `redactPhones`, CLI `--no-personal-data` / `--phones`, MCP arguments, browser extension options and `.pasteshield.json` ([#90](https://github.com/963239327/pasteshield-secret-sanitizer/issues/90))
- **Pro: protect your own AI sites** (browser extension): add a company AI portal or a self-hosted chat in the settings; the browser asks for access to that site only ([#89](https://github.com/963239327/pasteshield-secret-sanitizer/issues/89))
- **Protect AI chats in your browser too**: the editor offers the browser extension once after Sanitize Clipboard, in Get Started and with the command **PasteShield: Protect AI Chats in Your Browser** ([#88](https://github.com/963239327/pasteshield-secret-sanitizer/issues/88))

### Fixed
- **Copilot CLI plugin**: `restore_snippet` and `audit_workspace_secrets` now work in the session folder instead of failing with "needs a workspace root" ([#87](https://github.com/963239327/pasteshield-secret-sanitizer/issues/87))
- **MCP audit results carry no upgrade note**, so agents get only the findings ([#86](https://github.com/963239327/pasteshield-secret-sanitizer/issues/86))

## [1.2.16] - 2026-12-17

### Added
- **Protect GitHub Copilot CLI and Gemini CLI agents**: `pasteshield hook install --copilot|--gemini` masks secrets in what the agent reads and restores them in what it writes; the Copilot agent plugin and the Gemini CLI extension now include these hooks ([#81](https://github.com/963239327/pasteshield-secret-sanitizer/issues/81))
- **Copy AI replies with your real values** (browser extension): copying a selection or clicking the chat's own Copy button puts the real values on your clipboard instead of placeholders ([#79](https://github.com/963239327/pasteshield-secret-sanitizer/issues/79))
- **Dropped text and attached files are masked too** (browser extension): text dropped into the chat and `.env`, log and config files you attach or drop reach the AI as masked copies, with **Drop original** / **Attach original** to send them unchanged ([#80](https://github.com/963239327/pasteshield-secret-sanitizer/issues/80))

### Fixed (browser extension)
- **Files pasted into the chat are masked**: a file copied in Finder or Explorer and pasted with Ctrl/⌘+V no longer reaches the AI unmasked; where the page cannot take a masked copy the paste is stopped with a notice ([#85](https://github.com/963239327/pasteshield-secret-sanitizer/issues/85))
- **Secret files without a text extension are masked**: `credentials`, `id_rsa`, `.npmrc`, kubeconfig, `Dockerfile` and `*.tfstate` files are now checked like other text files ([#84](https://github.com/963239327/pasteshield-secret-sanitizer/issues/84))
- **Masked drops work in Firefox**: the page now receives the masked file or text instead of an empty one ([#80](https://github.com/963239327/pasteshield-secret-sanitizer/issues/80))

### Changed
- Release automation waits longer for npm to serve a new version before publishing the editor extensions ([#78](https://github.com/963239327/pasteshield-secret-sanitizer/issues/78))

## [1.2.15] - 2026-12-16

### Added
- **Browser extension on five more AI chats**: Microsoft Copilot, Perplexity, DeepSeek, Grok and Le Chat now get masked pastes and on-screen real values too ([#70](https://github.com/963239327/pasteshield-secret-sanitizer/issues/70))
- **Install as a Gemini CLI extension**: `gemini extensions install https://github.com/963239327/pasteshield-secret-sanitizer` adds the MCP server and usage notes ([#73](https://github.com/963239327/pasteshield-secret-sanitizer/issues/73))
- **GitHub Copilot agent plugin manifest** (`plugin.json` + `mcp.json`), so Copilot can add PasteShield's MCP server as a plugin ([#74](https://github.com/963239327/pasteshield-secret-sanitizer/issues/74))
- **Install as a Cursor plugin**: agent hooks and the MCP server in one package ([#75](https://github.com/963239327/pasteshield-secret-sanitizer/issues/75))

### Fixed
- **The MCP server finds your workspace when an agent host starts it elsewhere**: restore and audit use the workspace folder the host reports (MCP roots) instead of the plugin's own folder ([#74](https://github.com/963239327/pasteshield-secret-sanitizer/issues/74), [#75](https://github.com/963239327/pasteshield-secret-sanitizer/issues/75))

### Changed
- The npm package description and keywords lead with agent hooks, the pre-commit gate and the MCP server ([#76](https://github.com/963239327/pasteshield-secret-sanitizer/issues/76)); comparison notes now cover browser-extension tools ([#72](https://github.com/963239327/pasteshield-secret-sanitizer/issues/72))

## [1.2.14] - 2026-12-15

### Added
- **Browser extension for AI chat pages**, live on [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/ffeejigoapcghpmgmenjmkgomhljignc): masks secrets as you paste into AI chats in the browser, offers **Paste original**, and shows the real values in replies on your screen only; the same Pro key adds your company domains and custom patterns ([#65](https://github.com/963239327/pasteshield-secret-sanitizer/issues/65))
- **Protect AI coding agents**: `pasteshield hook install --claude|--cursor` masks secrets in what Claude Code and Cursor agents read and restores them in what they write; also installable as a Claude Code plugin from this repository ([#64](https://github.com/963239327/pasteshield-secret-sanitizer/issues/64))
- **Install the CLI and MCP server from npm**: `npm install -g pasteshield` or `npx -y pasteshield --mcp` ([#12](https://github.com/963239327/pasteshield-secret-sanitizer/issues/12))

### Fixed (browser extension)
- **Chat apps no longer crash when real values are shown**: values are drawn in PasteShield's own overlay instead of changing the page's text ([#69](https://github.com/963239327/pasteshield-secret-sanitizer/issues/69))
- **Pro rules stay on after a failed licence check**: an offline check is retried, so secrets matching your custom rules are still masked ([#68](https://github.com/963239327/pasteshield-secret-sanitizer/issues/68))
- **The paste notice stays open while you use it**, and keyboard focus returns where it was ([#67](https://github.com/963239327/pasteshield-secret-sanitizer/issues/67))
- **Real values show for placeholders inside syntax-highlighted code** ([#66](https://github.com/963239327/pasteshield-secret-sanitizer/issues/66))

## [1.2.13] - 2026-12-14

### Fixed
- **Command-line passwords given first are redacted**: `mysql -pPASS db`, `mongosh -p PASS`, `redis-cli -a PASS`, `smbclient -U user%PASS` ([#28](https://github.com/963239327/pasteshield-secret-sanitizer/issues/28))
- **Passwords written in prose are redacted**: "the password is X", "Password for root is: X", "use password X" ([#62](https://github.com/963239327/pasteshield-secret-sanitizer/issues/62))
- **More command-line secrets are redacted**: `az login -p`, any command's `--password`/`--token`/`--api-key`/`--client-secret` value and `kubectl --from-literal=password=` ([#48](https://github.com/963239327/pasteshield-secret-sanitizer/issues/48))
- **Credentials after any `Authorization` scheme** (`token`, `bearer`, `SSWS`, `Bot`, `GenieKey`…) are redacted, keeping the scheme ([#49](https://github.com/963239327/pasteshield-secret-sanitizer/issues/49))
- **Lower-case `basic` credentials** after an Authorization header (git `http.extraheader`) are redacted ([#54](https://github.com/963239327/pasteshield-secret-sanitizer/issues/54))
- **Registry credentials** in `.npmrc` (`//host/:_authToken=`, `_auth=`, `_password=`), Yarn `npmAuthIdent` and Composer `auth.json` are redacted ([#50](https://github.com/963239327/pasteshield-secret-sanitizer/issues/50))
- **Secrets set as a separate argument** (fish `set -gx`, csh `setenv`, Windows `setx`, `aws configure set`, `System.setProperty` / `os.Setenv` / `putenv`, `gh secret set --body`, `az keyvault secret set --value`) are redacted; variable references such as `--body "$VAR"` stay ([#51](https://github.com/963239327/pasteshield-secret-sanitizer/issues/51))
- **Values handed to secret stores are redacted**: `--secret-string`, SSM SecureString, keychain `-w`, `dotnet user-secrets`, `eas secret:create`, `fly`/`doppler`/`supabase secrets set`, `vault kv put`/`patch` pairs, and secrets fed through `<<<` or `echo … |` ([#53](https://github.com/963239327/pasteshield-secret-sanitizer/issues/53))
- **Tool-specific password options are redacted**: zip/unzip, 7z/rar, ldap* `-w`, sqlcmd/bcp, mosquitto, keytool/jarsigner, `gpg --passphrase`, `htpasswd -b`, and passwords piped into `sudo -S` or `--password-stdin` ([#55](https://github.com/963239327/pasteshield-secret-sanitizer/issues/55))
- **Windows `net use` and `net user` passwords are redacted** ([#56](https://github.com/963239327/pasteshield-secret-sanitizer/issues/56))
- **expect scripts**: the password sent after a password prompt is redacted, and `"password:"; send` no longer masks the text in between ([#57](https://github.com/963239327/pasteshield-secret-sanitizer/issues/57))
- **PostgreSQL `.pgpass` lines**: the password field is redacted ([#58](https://github.com/963239327/pasteshield-secret-sanitizer/issues/58))
- **Secrets after a comma** (`mount -o username=bob,password=…`, fstab, sshfs) are redacted; `f(a, password=password)` stays as code ([#59](https://github.com/963239327/pasteshield-secret-sanitizer/issues/59))
- **openssl `-k`/`-K`, ssh-keygen `-P`/`-N` and rclone `config create|update` secret pairs are redacted** ([#60](https://github.com/963239327/pasteshield-secret-sanitizer/issues/60))
- **Secrets in XML config are redacted**: Maven `settings.xml` `<password>`, .NET `<add key="ApiKey" value="…"/>`, `<entry key="db.password">` ([#46](https://github.com/963239327/pasteshield-secret-sanitizer/issues/46))
- **Code that reads a secret stays readable**: `getpass.getpass()`, `config.get(...)`, `self.api_key` are no longer masked ([#45](https://github.com/963239327/pasteshield-secret-sanitizer/issues/45))
- **No more freezes on long lines**: a base64 image, a minified bundle or minified CSS with SVG data URIs sanitizes in milliseconds instead of seconds or minutes ([#47](https://github.com/963239327/pasteshield-secret-sanitizer/issues/47)) ([#52](https://github.com/963239327/pasteshield-secret-sanitizer/issues/52))
- **Long lines of repeated CLI commands** (mysql, curl, mongo, redis-cli, smbclient, docker login, gh/az/eas secrets) no longer freeze sanitizing ([#61](https://github.com/963239327/pasteshield-secret-sanitizer/issues/61))
- **`init-policy` run from a subfolder** writes `.pasteshield.json` at the repository top level, where `scan` and the pre-commit gate read it ([#39](https://github.com/963239327/pasteshield-secret-sanitizer/issues/39))

### Added
- **Get Started walkthrough** for new installs: mask a paste, restore the AI reply, scan the workspace and ask @pasteshield, with a fake-secrets sample to try it ([#41](https://github.com/963239327/pasteshield-secret-sanitizer/issues/41))

## [1.2.12] - 2026-12-13

### Fixed
- **Piped CLI output is complete**: `pasteshield sanitize … | pbcopy` and `restore | pbcopy` no longer stop at 64 KB ([#26](https://github.com/963239327/pasteshield-secret-sanitizer/issues/26)).
- **Webhook URLs are redacted**: Slack, Discord, Microsoft Teams and Google Chat webhook URLs become `<WEBHOOK_URL_N>` (host kept readable), and `scan`, `pre-commit` and the MCP audit flag them ([#27](https://github.com/963239327/pasteshield-secret-sanitizer/issues/27)).
- **Command-line passwords are redacted**: `mysql -pPASS`, `docker login -p`, `--password PASS`, `redis-cli -a`, `sshpass -p`, `smbclient -U user%pass` and `.netrc` passwords become `<CLI_PASSWORD_N>` ([#28](https://github.com/963239327/pasteshield-secret-sanitizer/issues/28)).
- **`init-policy --install-hook` installs the hook where git runs it**: husky and any `core.hooksPath`, subfolders and linked worktrees; outside a git checkout it says so and exits 1 ([#34](https://github.com/963239327/pasteshield-secret-sanitizer/issues/34)).
- **Code that names a secret stays readable**: type annotations (`secret: string`, `Option<String>`) and environment-variable reads (`process.env.SECRET`, `os.getenv(…)`) are no longer redacted ([#33](https://github.com/963239327/pasteshield-secret-sanitizer/issues/33)).
- **Sanitizing twice keeps `curl -u` restorable**: a second pass leaves `<HTTP_AUTH_N>` alone, so restore returns the password ([#35](https://github.com/963239327/pasteshield-secret-sanitizer/issues/35)).
- **`.vsix` download links in the CLI help and README point at their release tag**, so they keep working after the next release ([#31](https://github.com/963239327/pasteshield-secret-sanitizer/issues/31)).

### Added
- **Store page demo**: the Marketplace and Open VSX page opens with an image of sanitize → AI reply → restore ([#37](https://github.com/963239327/pasteshield-secret-sanitizer/issues/37)).
- **Store listing: categories, keywords and description** use the words people search for ([#11](https://github.com/963239327/pasteshield-secret-sanitizer/issues/11)).
- **One-time rating ask** after the 3rd successful Restore; `pasteshield.ratingPrompt` turns it off ([#38](https://github.com/963239327/pasteshield-secret-sanitizer/issues/38)).

## [1.2.11] - 2026-12-12

### Added
- **`@pasteshield` in Copilot Chat** (VS Code 1.90+): your question, `#file` attachments and earlier turns go to the model sanitized, and the reply streams back with your real values. `/fix` asks for corrected code, `/scan` lists the secrets masked without a model call, a button copies the reply with placeholders, and `pasteshield.chat.restoreReplies` turns restoring off. Hosts without the chat API (Cursor, Windsurf) are unaffected ([#25](https://github.com/963239327/pasteshield-secret-sanitizer/issues/25)).
- **Keys with no known prefix are caught**: random-looking values in quotes or `NAME=value` / `NAME: value` assignments (20+ characters, high entropy, not word-like, not a hash, UUID, version, URL or file name) are redacted as `<ENV_SECRET_N>`; `PASSPHRASE` joins the env-name rules. Turn it off with `--no-entropy`, `"entropy": false` in `.pasteshield.json`, or `pasteshield.entropyDetection` ([#24](https://github.com/963239327/pasteshield-secret-sanitizer/issues/24)).

## [1.2.10] - 2026-12-11

### Fixed
- **The MCP `audit_workspace_secrets` tool stays inside your workspace**: `targetPath` must lie under the workspace root (the server's folder or `PASTESHIELD_WORKSPACE_ROOT`), so a prompt-injected "audit ~/.ssh" is refused; symlinks that lead outside are skipped, symlink loops are read once, and unreadable files or folders are counted in `skipped` instead of failing the whole audit ([#22](https://github.com/963239327/pasteshield-secret-sanitizer/issues/22)).

## [1.2.9] - 2026-12-11

### Fixed
- **Passwords in URLs are always redacted**: `redis://:password@host` (the usual Redis form) becomes `<DB_URI_N>`, and the password in any other URL (`https://user:password@host`, git, FTP, proxies) becomes `<URL_PASSWORD_N>` while the user and host stay readable. Before, these were hidden only when they happened to look like an email address, and never by `scan`, `pre-commit` or the MCP audit ([#19](https://github.com/963239327/pasteshield-secret-sanitizer/issues/19)).
- **HTTP Basic credentials are redacted**: `Authorization: Basic …` headers and `curl -u user:password` / `--user` passwords become `<HTTP_AUTH_N>`; the user name stays ([#20](https://github.com/963239327/pasteshield-secret-sanitizer/issues/20)).
- **Masked previews no longer give away short secrets**: scan results, the MCP audit, the Pro audit report and hover previews show no characters of a value under 16 characters, and at most a quarter of a longer one ([#21](https://github.com/963239327/pasteshield-secret-sanitizer/issues/21)).

## [1.2.8] - 2026-12-10

### Added
- **Sanitize Clipboard for AI** (`Cmd+Shift+Alt+V` / `Ctrl+Shift+Alt+V`): sanitizes text you copied from a terminal, browser tab or log right on the clipboard, with no editor needed. In VS Code 1.97+ the editor's paste options also offer **Paste sanitized** when the clipboard holds secrets ([#17](https://github.com/963239327/pasteshield-secret-sanitizer/issues/17)).
- **20 more providers detected by their token prefix**: GitLab, Hugging Face, Groq, xAI, Replicate, Perplexity, Shopify, DigitalOcean, Linear, Notion, Supabase, Doppler, Sentry (tokens and whole DSNs), Twilio, Telegram, Discord, Mailgun, Atlassian, Databricks and Postman tokens are now redacted as `<ENV_SECRET_N>` even without a `*_TOKEN=` name around them ([#18](https://github.com/963239327/pasteshield-secret-sanitizer/issues/18)).
- **Optional keychain vault** (`pasteshield.persistVault`, off by default): keeps the placeholder mappings in your OS keychain through VS Code's SecretStorage, per workspace, so Restore still works after a reload or restart. They expire after `pasteshield.persistVaultHours` (24 by default), and **Clear Session Vault** or turning the setting off deletes them. Restore offers it once when it meets placeholders from an earlier session ([#16](https://github.com/963239327/pasteshield-secret-sanitizer/issues/16)).

## [1.2.7] - 2026-12-09

### Fixed
- **`pasteshield init-policy --install-hook` keeps your own pre-commit hook**: it used to replace an existing `.git/hooks/pre-commit` without asking. Now it leaves a hook it did not write untouched, prints the line to add, and exits with code 1. The hook it writes runs the `pasteshield` CLI on your `PATH`, or else the release that installed it, pinned to its tag, instead of whatever is on `main` at each commit ([#15](https://github.com/963239327/pasteshield-secret-sanitizer/issues/15)).

## [1.2.6] - 2026-12-09

### Fixed
- **Pro comes back without a restart after starting offline**: if Gumroad could not be reached when the editor started, your saved Pro key is checked again the next time you use a Pro feature, so the context pack, full leak report and team policy work once you are online. A saved key no longer triggers the "upgrade to Pro" reminder ([#14](https://github.com/963239327/pasteshield-secret-sanitizer/issues/14)).

### Changed
- The extension page lists two more local-only tools from CraftLeaf Studio: CleanPrint (save AI chats as PDF or Markdown) and RedacStep (step-by-step guides with secrets blurred) ([#13](https://github.com/963239327/pasteshield-secret-sanitizer/issues/13)).

## [1.2.5] - 2026-12-08

### Fixed
- **More secrets are caught**: a password inside a connection string (`Server=db;User Id=sa;Password=...;`), an API key in a quoted header (`curl -H "X-API-Key: ..."`) and secrets in URL query parameters (`?api_key=...`, `&access_token=...`, Azure SAS `&sig=...`) now become `<ENV_SECRET_N>`; the rest of the query string stays as it is ([#10](https://github.com/963239327/pasteshield-secret-sanitizer/issues/10)).

## [1.2.4] - 2026-12-08

### Fixed
- **Secret scans of a git diff name the file and line**: the pre-commit gate, `pasteshield scan --git-diff` and the extension's *Scan Uncommitted Git Diff* now report `src/app.js:4` instead of a line of the diff output (`git-diff-staged:22`), so you can find what to fix in a commit that touches many files. Only added lines are scanned ([#7](https://github.com/963239327/pasteshield-secret-sanitizer/issues/7)).

## [1.2.3] - 2026-12-08

### Fixed
- **Every `*_TOKEN` and `*_PASS` variable is redacted**: `DISCORD_TOKEN`, `SLACK_TOKEN`, `HF_TOKEN`, `GITHUB_TOKEN`, a YAML `token:` key and `DB_PASS` now become `<ENV_SECRET_N>`, as the docs promised. Keys that only contain the word (`max_tokens`, `tokenizer`, `TOKEN_TYPE`, `BYPASS_MODE`) stay as they are ([#5](https://github.com/963239327/pasteshield-secret-sanitizer/issues/5)).
- **MCP `restore_snippet` no longer hands secrets to the AI**: it now writes the restored text to a file inside the workspace root (`outputPath`, relative to the server's folder or `PASTESHIELD_WORKSPACE_ROOT`) and answers only with the file name and counts. Paths outside the root are refused ([#6](https://github.com/963239327/pasteshield-secret-sanitizer/issues/6)).
- **⌥⌘S is Save All again on macOS**: `PasteShield: Sanitize Current Editor` no longer has a default shortcut (it is in the command palette and the editor context menu), and it asks before rewriting a whole file ([#8](https://github.com/963239327/pasteshield-secret-sanitizer/issues/8)).

## [1.2.2] - 2026-12-07

### Changed
- **Free Secret Leak Scan preview**: `PasteShield: Scan Workspace / Git Diff for Secret Leaks` now runs for everyone. Free users see how many potential secrets the built-in detectors found and in which files (values stay masked); PasteShield Pro opens the full Markdown report with every file, line and severity, plus your company domains and custom rules.
- Upgrade links now say which prompt they came from, so we can tell which Pro features people actually want (no tracking inside the extension; only the Gumroad link carries a `utm_content` tag).

## [1.2.1] - 2026-12-07

### Fixed
- **Pro Secret Leak Audit applies your custom rules**: `PasteShield: Scan Workspace / Git Diff for Secret Leaks` (and the CLI `scan` / `pre-commit`) now redact and report your company domains and custom patterns from settings and `.pasteshield.json`, not only the built-in detectors ([#1](https://github.com/963239327/pasteshield-secret-sanitizer/issues/1)).
- **Unquoted `.env` assignments in diffs**: the CLI `pre-commit` and `scan --git-diff` now catch added lines such as `+DB_PASSWORD=…` ([#2](https://github.com/963239327/pasteshield-secret-sanitizer/issues/2)).
- **MCP `sanitize_snippet`** returns `categoriesDetected` again ([#3](https://github.com/963239327/pasteshield-secret-sanitizer/issues/3)).

### Changed
- The extension, the `.mcpb` bundle and the MCP registry entry are now built and published from the public repository by one tagged GitHub Actions release ([#4](https://github.com/963239327/pasteshield-secret-sanitizer/issues/4)).

## [1.2.0] - 2026-11-17

### Added & Improved
- **1-Hotkey Round-Trip AI Auto-Unmask (`Cmd+Alt+V` / `Ctrl+Alt+V`)**: New `PasteShield: Paste & Auto-Unmask AI Reply at Cursor` command restores all session-vault `<CATEGORY_N>` placeholders inside clipboard AI code replies and pastes directly at your active cursor in `<1ms`.
- **Live Masked Hover Preview over `<CATEGORY_N>` Placeholders**: Hovering any vaulted placeholder token in VS Code or Cursor displays its category and masked preview (e.g. `sk-p••••abcd`) from local RAM without exposing raw secrets.
- **Team `.pasteshield.json` Policy & Git `pre-commit` Gate (`$29` 5-Seat Team Pack / `$9` Solo Pro)**: Workspace `.pasteshield.json` policy loader + `PasteShield: Initialize Team .pasteshield.json & Git Pre-Commit Gate` command and CLI `init-policy` / `pre-commit` commands.
- **Official Model Context Protocol Registry (`io.github.963239327/pasteshield-secret-sanitizer`)**: Published `.mcpb` + `server.json` via GitHub Actions OIDC.

## [1.1.2] - 2026-11-17

### Added & Improved
- **Local Protection Counter & Non-Intrusive Value Milestones**: Status bar tooltip now shows cumulative secrets protected strictly in local storage (zero secret values persisted), with a polite one-time Pro upgrade option at 10 and 50 protected secrets (including permanent `"Don't Remind Me"` dismissal) plus direct `Get PasteShield Pro` / `All-Access Pass` quick-menu links.
- **MCP & AI IDE Discovery**: Linked directly to `https://github.com/963239327/pasteshield-secret-sanitizer` and added `mcp`, `claude`, and `chatgpt` marketplace keywords.

## [1.1.1] - 2026-11-16

### Fixed & Hardened
- **Gumroad 2026+ `product_id` License Verification**: Passes canonical Gumroad `product_id` alongside `product_permalink` to `api.gumroad.com/v2/licenses/verify` so newly created 2026+ Gumroad SKUs and All-Access Pass keys verify reliably without hitting Gumroad's deprecated permalink-only cutoff.

## [1.1.0] - 2026-11-15

### Added & Changed
- **Hardened Gumroad License Verification (`v1.1.0`)**: Upgraded Pro activation across VS Code, Cursor, CLI, and Local MCP Server to verify Gumroad license keys directly via `api.gumroad.com/v2/licenses/verify` while keeping 100% of code/secret vault operations strictly in local RAM.
- **Local stdio Model Context Protocol (`--mcp`) Companion**: Zero-dependency MCP server (`sanitize_snippet`, `restore_snippet`, `audit_workspace_secrets`) available in the public repository.

## [1.0.0] - 2026-11-13

### Added
- **Reversible Deterministic Sanitizer Engine (`sanitizer-core.js`)**: Detects and redacts 10 core credential & PII classes (`OPENAI_KEY`, `AWS_ACCESS_KEY`, `GITHUB_TOKEN`, `BEARER_JWT`, `AZURE_CONN_STR`, `DB_URI`, `PRIVATE_KEY_BLOCK`, `INTERNAL_IP`, `EMAIL`, `ENV_SECRET`) into numbered semantic placeholders while preserving an in-memory bidirectional session vault.
- **1-Click Clipboard & Selection Restoration**: Seamlessly restores `<PLACEHOLDER_N>` tokens from AI code responses back to exact original values locally.
- **Status Bar Shield Indicator & Quick Menu**: Live count of vaulted session tokens and rapid access to all PasteShield workflows.
- **PasteShield Pro Lifetime Gumroad License Unlock**:
  - Custom regular expression & internal company domain redaction rules (`pasteshield.customPatterns`, `pasteshield.companyDomains`).
  - Multi-File Sanitized AI Markdown Context Pack exporter across open editor tabs or selected Explorer directories.
  - Workspace & uncommitted `git diff` Secret Leak Audit Markdown report with masked previews.
