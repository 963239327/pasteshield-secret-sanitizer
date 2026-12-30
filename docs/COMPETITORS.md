# PasteShield competitors

Last checked: 2026-12-25, ~13:45 PT (VS Code Marketplace gallery API, Open VSX API, Chrome Web Store and Edge Add-ons pages, rivals' own sites). Next refresh: 2027-01-24. Re-check each listing before relying on a number.

PasteShield masks secrets and PII before text reaches an AI and shows the real values again in the reply, locally, in the editor, the CLI, an MCP server and the browser. No cloud processing, no telemetry.

## Editor and agents (VS Code, Cursor, Open VSX)

| Competitor | Price | Numbers (2026-12-25) | Does better than us | We do better |
| --- | --- | --- | --- | --- |
| [DryLake](https://marketplace.visualstudio.com/items?itemName=xupracorp.drylake) | unknown | 424 installs, 1 rating (5.0); 1.6.2 on 2026-12-15; leads 'mcp security' and 'claude code security' | Local firewall for every Claude Code and Codex tool call: blocks destructive deletes, credential reads, exfiltration, prompt injection; audits MCP servers | Masks secrets and PII in what you paste and restores them in replies; browser, CLI and MCP from one engine |
| [ArmorIQ Sentry](https://marketplace.visualstudio.com/items?itemName=armoriq-io.armoriq-sentry) | unknown | 374 installs, 5 ratings (5.0); 0.4.15 on 2026-01-10 | MCP server scanner with SAFE-MCP compliance scores | Protects the prompt itself, not just the server list; open source |
| [ZeroShare AI Security](https://marketplace.visualstudio.com/items?itemName=zeroshare.zeroshare) | Free extension; ZeroShare Gateway price unknown | 272 installs, 0 ratings; 0.6.2 on 2026-02-04 | Sells to teams: enforces PII redaction and secret blocking on all Copilot/Claude/Codeium traffic | Local only: no gateway, no cloud |
| [Quell](https://marketplace.visualstudio.com/items?itemName=Sonofg0tham.quell) | Free, MIT | 26 installs, 1 rating (5.0); [Open VSX](https://open-vsx.org/extension/Sonofg0tham/quell) 4,040 downloads; 2.9.3 on 2026-12-15 | Prompt-injection flags, inline highlights, hooks/CI; ships often | Reversible restore across editor, CLI, MCP and browser; @pasteshield Copilot Chat participant |
| [SafePasta](https://marketplace.visualstudio.com/items?itemName=rabah-boucenna.safepasta) | Free, open source | 1 install, 0 ratings; published 2026-12-23 (read 2026-12-30); 1st for "chatgpt secrets" (we are 5th), "claude code secrets" (we are 7th), "hide secrets" and "copy without secrets" | Our closest rival: masks on copy and restores the real values in the answer, offline; custom words are free (ours are Pro); a Windows app covers secrets in screenshots | Agent hooks, MCP, CLI and AI chat pages in the browser |
| [SecretShield (patricio0312rev)](https://marketplace.visualstudio.com/items?itemName=patricio0312rev.secretshield-patricio0312rev) | Free | 38 installs, 1 rating (5.0); 0.1.3 on 2025-12-29 | Out-installs us with a v0.1 and a plain "safe paste for AI" pitch | Detection breadth, restore, CLI/MCP |

**Hide secrets on screen (Marketplace Gallery API, 2026-12-26, [#161](https://github.com/963239327/pasteshield-secret-sanitizer/issues/161)):** [ignoreit](https://marketplace.visualstudio.com/items?itemName=marcdomain.ignoreit) (free, 1,820 installs, about 5 a week since 2020-03) pitches "Keep secrets out of Git, AI tools and screen shares": draws secret values as dots on screen and copies without secrets. Of 46 VS Code entrants on the "hide env" / "env mask" searches published since 2025-06, only env-masker (24 a week), hide-env (7), shush (5.8) and dotenv-mask-editor (5.7) average 5 or more installs a week; most get 1-2. They mask `KEY=value` lines in `.env`; we mask what our 14 detectors find (URLs, PEM keys, YAML/JSON tokens) in credential files. Stop rule: if none of the #161 queries reaches the top 20, revert the wording, keep the mask and record it here.

On-screen maskers published since October (Marketplace Gallery API, 2026-12-30). A top rank in these searches brings few installs by itself, so expect 0-3 extra a week from #161, most likely about 1:

| Extension | Published | Rank | Installs | Per week |
| --- | --- | --- | --: | --: |
| [rashid-secret-blur](https://marketplace.visualstudio.com/items?itemName=Rashidlab.rashid-secret-blur) | 2026-10-31 | 5 "screen share secrets", 8 "hide secrets" | 26 | 3.0 |
| [cloak-env-secrets](https://marketplace.visualstudio.com/items?itemName=PRYSKY-Studio.cloak-env-secrets) | 2026-11-17 | 1 "mask secrets", 3 "hide env", 2 "env mask" | 9 | 1.5 |
| [vee9-env-guard](https://marketplace.visualstudio.com/items?itemName=Vee9.vee9-env-guard) | 2026-11-17 | 10 "hide env", 10 "env mask" | 3 | 0.5 |
| [ghostkey](https://marketplace.visualstudio.com/items?itemName=apmlabs.ghostkey) | 2026-12-24 | 2 "screen share secrets", 7 "hide secrets" | 0 | 0 |

**'pii' search (Marketplace, 2026-12-25):** [PII Guardian](https://marketplace.visualstudio.com/items?itemName=DevSpark.pii-guardian) 22 installs and [PII Redact](https://marketplace.visualstudio.com/items?itemName=com-princepy.pii-redact) 17 lead; we are not in the top 50 ([#135](https://github.com/963239327/pasteshield-secret-sanitizer/issues/135)).

Also seen: [PasteGuard](https://marketplace.visualstudio.com/items?itemName=PraveenRajRagunathan.pasteguard) (20 installs, warns before a paste into Copilot Chat), [SoterAI IDE Guard](https://marketplace.visualstudio.com/items?itemName=soterai.soterai-ide-guard) (12 installs, Windows only). [Gitleaks](https://github.com/gitleaks/gitleaks) stays the free CI reference for secrets in commits; we protect prompts and the clipboard, which never reach a commit.

## Browser (Chrome Web Store, Edge Add-ons, Firefox)

| Competitor | Price | Numbers (2026-12-25) | Does better than us | We do better |
| --- | --- | --- | --- | --- |
| [Caviard](https://chromewebstore.google.com/detail/ncdaondhpapnhbeadnbcgpfmknhcoafh) | [Free up to 10 protected values per document; lifetime $9 per device](https://www.caviard.ai/pricing) | 401 users, 1 rating (5.0); 1.18 on 2026-09-23; its site claims "50K+" | PII masking with a big claimed user base, PDF redaction, enterprise by contact | Secrets as well as PII; restores real values in replies; editor, CLI and MCP; open source |
| [PasteSecure](https://chromewebstore.google.com/detail/ebolpbgeaeammpddffibagpobicfnhoc) | Free, in-app purchases | 306 users, 1 rating (5.0); 2.0.7 on 2026-09-29 | Any site with per-site policies, file scanning, restorable vault, reports | Open source; same engine as the editor, CLI and MCP |
| [Safe Privacy Mask](https://chromewebstore.google.com/detail/dolbgodnepfgengheoffkjbpfhenjghm) | Free | 124 users, 4 ratings (5.0); 3.0 on 2026-12-18 | PII rules for 40+ countries, client names, right-click masking | Masks on paste without a step; API keys and .env secrets; restore |
| [ClicGuard](https://chromewebstore.google.com/detail/llmdfjdheefiahmamngpndchfabgobma) | Free, in-app purchases | 3 users, 0 ratings; 1.0.1 on 2026-11-24 | Client names returned in the answer (why [#129](https://github.com/963239327/pasteshield-secret-sanitizer/issues/129) exists) | Typed placeholders with restore everywhere; editor and agents |

Also seen: [Prompt Armour](https://chromewebstore.google.com/detail/kahecjbmmcenhacihcpkgapcnaggehjo) (28 users, 4 ratings, live highlighting), RedactPrompt, ZeroReveal, Rexvo, Prompt Seal, Private Guard, LLM Guardian.

**PasteShield on 2026-12-25:** Marketplace 2 installs / 592 downloads, 0 ratings; Open VSX 4,211 downloads, 0 ratings; Chrome 2 users, 0 ratings, still 1.2.21; Edge 0 users, 0 ratings (1.2.22 live, 1.2.24 in review); Firefox not yet public (AMO API 401). Store downloads include update downloads, so they overstate installs.

## Open gaps that cost us users or sales

- 0 ratings on every store while rivals show 5.0, still true after the rating prompt from [#38](https://github.com/963239327/pasteshield-secret-sanitizer/issues/38) shipped. No open issue yet.
- Chrome still serves 1.2.21: [#131](https://github.com/963239327/pasteshield-secret-sanitizer/issues/131).
- The editor listing never said PII, so 'pii' and 'data loss prevention' searches miss us: [#135](https://github.com/963239327/pasteshield-secret-sanitizer/issues/135).
- Team buyers pay for enforcement (ZeroShare's gateway), not for a licence key. No issue yet; note only.
