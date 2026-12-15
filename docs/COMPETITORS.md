# PasteShield competitors

Last checked: 2026-12-15 (VS Code Marketplace gallery API, Open VSX API, Chrome Web Store pages). Re-check each listing before relying on a number.

PasteShield masks secrets before text reaches an AI and shows the real values again in the reply, locally, in the editor, the CLI, an MCP server and the browser. No cloud processing, no telemetry.

## Editor (VS Code, Cursor, Open VSX)

| Competitor | Price | Numbers (2026-12-15) | Does better than us | We do better |
| --- | --- | --- | --- | --- |
| [Quell](https://marketplace.visualstudio.com/items?itemName=Sonofg0tham.quell) | Free, MIT | 25 installs / 613 downloads, 1 rating (5.0); 2.9.3 on 2026-12-15; [Open VSX](https://open-vsx.org/extension/Sonofg0tham/quell) too | Prompt-injection flags, inline highlights, hooks/CI; ships often | Reversible restore across editor, CLI, MCP and browser; @pasteshield Copilot Chat participant |
| [SecretShield (patricio0312rev)](https://marketplace.visualstudio.com/items?itemName=patricio0312rev.secretshield-patricio0312rev) | Free | 37 installs; no update since 0.1.3 on 2025-12-29 | Out-installs us with a v0.1 and a plain "safe paste for AI" pitch | Detection breadth, restore, CLI/MCP |
| [PasteGuard](https://marketplace.visualstudio.com/items?itemName=PraveenRajRagunathan.pasteguard) | Free | 20 installs, 0 ratings | Simple warn-before-paste into Copilot Chat | We mask and let the paste go through, then restore |
| [SoterAI Secret Guard](https://marketplace.visualstudio.com/items?itemName=soterai.soterai-ide-guard) | Free (Windows x64 only) | 11 installs / 1,161 downloads, 1 rating (5.0) | Review screen for redacted code and logs, optional vault | Cross-platform, open source |
| [ZeroShare AI Security](https://marketplace.visualstudio.com/items?itemName=zeroshare.zeroshare) | Free extension; needs a ZeroShare Gateway (price not checked) | 267 installs, the most in the niche | Sells to teams: enforces redaction on all Copilot/Claude/Codeium traffic | Local only: no gateway, no cloud |

[Gitleaks](https://github.com/gitleaks/gitleaks) stays the free CI reference for secrets in commits; we protect prompts and the clipboard, which never reach a commit.

## Browser (Chrome Web Store, Edge Add-ons)

Searching "redact api keys chatgpt" returns at least 9 local redactors; most name only ChatGPT, Claude and Gemini.

| Competitor | Price | Numbers (2026-12-15) | Does better than us | We do better |
| --- | --- | --- | --- | --- |
| [PasteSecure](https://chromewebstore.google.com/detail/ebolpbgeaeammpddffibagpobicfnhoc) | Free, in-app purchases | 209 users, Featured, 1 rating (5.0); 2.0.7 on 2026-09-29 | Any site (email, tickets) with per-site policies, file scanning up to 20 MB, restorable vault, insights and reports, PII and financial data | Open source; the same engine as the editor, CLI and MCP; real values shown in replies |
| [Prompt Armour](https://chromewebstore.google.com/detail/kahecjbmmcenhacihcpkgapcnaggehjo) | Free | 30 users, 4 ratings (5.0); 1.0.1 on 2026-03-15 | Live highlighting while typing, entropy scanner, names and places via light NLP, three redaction modes | Restores real values in replies; open source |
| [RedactPrompt](https://chromewebstore.google.com/detail/kfpaanahlgdlkgliagipkelfanonanmi) | Free | 3 ratings; 0.2.23 on 2026-12-10 | PII such as national ID numbers and addresses, flagged as you type | Masks on paste without a step; restores real values; editor, CLI and MCP |
| [ZeroReveal](https://chromewebstore.google.com/detail/bkpajpahflmhllklcdhjimehobdajhdp) | Free | 14 users, 2 ratings; 3.1 on 2026-05-25 | One-click PII redaction (emails, phones, names) | Typed placeholders (`<OPENAI_KEY_1>`) with restore; nine chat sites since #70 |

Also listed: Rexvo, Prompt Seal, Private Guard (restores in responses too), LLM Guardian (10 users, last update 2024-11-17).

**PasteShield on 2026-12-15:** Marketplace 2 installs / 367 downloads, 0 ratings; Open VSX 3,066 downloads, 0 ratings; Edge Add-ons live, 0 users; Pro ($9 Solo / $29 Team / $19 All-Access bundle) 0 sales. Store downloads include update downloads, so they overstate installs.

## Gaps that cost us users or sales

- Browser site coverage: only ChatGPT, Claude and Gemini until #70 (Microsoft Copilot, Perplexity, DeepSeek, Grok, Le Chat) ships: [#70](https://github.com/963239327/pasteshield-secret-sanitizer/issues/70).
- The Pro checkout page did not mention the browser extension: fixed in [#71](https://github.com/963239327/pasteshield-secret-sanitizer/issues/71).
- 0 ratings on every store while rivals show 5.0, still true after [#38](https://github.com/963239327/pasteshield-secret-sanitizer/issues/38).
- Team buyers pay for enforcement (ZeroShare's gateway), not for a licence key. No issue yet; note only.
