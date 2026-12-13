# PasteShield competitors

Last checked: 2026-12-13 (VS Code Marketplace gallery API, Open VSX API). Re-check each listing before relying on a number.

PasteShield redacts secrets before code reaches an AI and restores the real values in the reply, locally, in the editor, the CLI and an MCP server. No cloud processing, no telemetry.

| Competitor | Price | Numbers (2026-12-13) | Does better than us | We do better |
| --- | --- | --- | --- | --- |
| [Quell](https://marketplace.visualstudio.com/items?itemName=Sonofg0tham.quell) | Free, MIT | Marketplace 25 installs / 608 downloads, 1 rating (5.0); [Open VSX](https://open-vsx.org/extension/Sonofg0tham/quell) 3,788 downloads; last release 2.9.2 on 2026-09-15 | Prompt-injection flags, inline highlights, hooks/CI; 25× our Marketplace installs | Reversible restore across editor, CLI and MCP; web playground; @pasteshield Copilot Chat participant |
| [SecretShield (patricio0312rev)](https://marketplace.visualstudio.com/items?itemName=patricio0312rev.secretshield-patricio0312rev) | Free | 37 installs / 379 downloads, 1 rating (5.0); no update since 0.1.3 on 2025-12-29 | Out-installs us with a v0.1 and a plain "safe paste for AI" pitch | Detection breadth, restore, CLI/MCP |
| [PasteGuard](https://marketplace.visualstudio.com/items?itemName=PraveenRajRagunathan.pasteguard) | Free | 20 installs / 309 downloads, 0 ratings | Simple warn-before-paste into Copilot Chat | We redact and let the paste go through, then restore |
| [SoterAI Secret Guard](https://marketplace.visualstudio.com/items?itemName=soterai.soterai-ide-guard) | Free (Windows x64 only) | 11 installs / 1,148 downloads, 1 rating (5.0); 1.3.1 on 2026-12-09 | Review screen for redacted code and logs, optional vault | Cross-platform, open source |
| [ZeroShare AI Security](https://marketplace.visualstudio.com/items?itemName=zeroshare.zeroshare) | Free extension; needs a ZeroShare Gateway (price not checked) | 267 installs / 381 downloads, the most installs in the niche | Sells to teams: enforces redaction on all Copilot/Claude/Codeium traffic | Local only: no gateway, no cloud |
| [Gitleaks](https://github.com/gitleaks/gitleaks) | Free, open source | CLI/CI reference | Huge rule set, the CI standard | Protects prompts and the clipboard, which never reach a commit |

**PasteShield on that date:** Marketplace 1 install / 323 downloads, 0 ratings; Open VSX 2,793 downloads, 0 ratings; Pro ($9 Solo / $29 Team / $19 All-Access bundle) 0 sales. Store downloads include update downloads, so they overstate installs.

## Gaps that cost us users or sales

- The listing has no screenshot or demo of the sanitize → ask → restore loop: [#37](https://github.com/963239327/pasteshield-secret-sanitizer/issues/37).
- 0 ratings on both stores while rivals show 5.0 (1): [#38](https://github.com/963239327/pasteshield-secret-sanitizer/issues/38).
- Not on npm or in agent hooks: [#12](https://github.com/963239327/pasteshield-secret-sanitizer/issues/12).
- Listing search terms ("secrets", "API key", ".env"): [#11](https://github.com/963239327/pasteshield-secret-sanitizer/issues/11).
- Team buyers pay for enforcement (ZeroShare's gateway), not for a licence key. No issue yet; note only.
