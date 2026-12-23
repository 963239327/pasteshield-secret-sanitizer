# PasteShield — launch fact sheet

> **Claims:** a post or draft claims only what the stores serve on the day it goes out. Before launch day, read the VS Code Marketplace, Open VSX, Chrome Web Store and Edge Add-ons versions and correct anything below that no longer holds (prices come from `docs/gumroad-pro.json`). No detector counts in launch copy: they grow with releases.

> **Tagged links:** every post links the product page with `utm_source=<site>&utm_medium=launch&utm_campaign=pasteshield-<site>`. Never post an untagged link: a launch happens once.

---

## Product Hunt (#92)

> **Scheduled for Monday 2026-12-28, 12:01 AM PST** (owner chose option A on #92, 2026-12-17; agents build the draft and schedule it on the owner's account `@icodewoods`, edited in the isolated Chrome). It is on the homepage for 24 hours. Launch-day replies come only from the owner (`playbooks/channels/launch-sites.md`); the owner-ask on #92 gives the reply windows. The social run shares the Product Hunt link on Bluesky and Threads that day (campaign `pasteshield-producthunt`).
> - Before 2026-12-27: re-read the store versions and the Pro price; if v1.2.17 is live on the Edge store, the description may add "card numbers and IBANs" (#90) and "your own AI sites" (#89).
> - Before 2026-12-27: re-read `_esbAllowlist` in Chrome's update check for `ijnbemfmajeojenchanlfcjkgoaidnde` (`curl -s 'https://clients2.google.com/service/update2/crx?response=updatecheck&prodversion=131.0&acceptformat=crx3&x=id%3Dijnbemfmajeojenchanlfcjkgoaidnde%26uc'`); if it is `true`, drop the "Proceed with caution" reply below and the landing page's note under the Chrome button (#112).
> - Traps: change the description only in the draft editor, never on the first "Introduce the product" step (its WebSocket fails in the isolated Chrome and locks that form). The first comment is a TipTap editor (set it through the element's `editor` instance). Read fields as `input[name=…]`/`textarea[name=…]`. Clicking a day in the Reschedule picker reschedules at once, with no confirm step.

- **Draft:** ID 1368460, edit at `https://www.producthunt.com/posts/pasteshield/edit`; read back after a reload on 2026-12-17: all 7 required items done, "Scheduled · December 28th, 2026 12:01 AM PST".
- **Name:** `PasteShield`
- **Website:** `https://963239327.github.io/craftleaf-studio/extensions/pasteshield/?utm_source=producthunt&utm_medium=launch&utm_campaign=pasteshield-ph`. The page links every live install path: VS Code Marketplace, Open VSX, Chrome Web Store, Edge Add-ons, npm (`npx pasteshield`), the agent hooks and plugins, the local MCP server and the offline `.vsix` (craftleaf-studio 8e245a6).
- **Tagline (56 of 60 chars):** `Mask API keys before ChatGPT, Claude or Cursor sees them`
- **Description (256 of 260 chars; Product Hunt strips `<…>`, so no placeholder example):** `PasteShield swaps API keys, tokens and passwords for numbered placeholders before code reaches ChatGPT, Claude or Cursor, then restores the real values in the reply, on your machine. VS Code, Chrome, Edge, CLI, MCP, agent hooks. Free MIT core; Pro $9 once.`
- **Launch tags (3):** `Developer Tools`, `Privacy`, `Artificial Intelligence`
- **Pricing:** Free options (free MIT core, optional one-time Pro).
- **Launch offer (#115):** Gumroad offer code `PRODUCTHUNT`, 40 % off Pro Solo and Team, valid 2026-12-23 to 2027-01-04 23:59 PT (set as the code's `expires_at`, so it stops on its own; read back signed out at `https://stardustdemo.gumroad.com/l/pasteshield-pro/PRODUCTHUNT`). List prices stay $9 / $29. Link: `https://stardustdemo.gumroad.com/l/pasteshield-pro/PRODUCTHUNT?utm_source=producthunt&utm_medium=launch&utm_campaign=pasteshield-ph`. On 2027-01-05 remove the offer line from the first comment and this sheet, then grep the live surfaces for `PRODUCTHUNT`.
- **Thumbnail:** `assets/icon-512.png`
- **Gallery (in this order):**
  1. `assets/demo-sanitize-restore.png`
  2. `browser-extension/store/01-paste-masked-1280x800.png`
  3. `assets/screenshot_1_before_after.png`
- **Other links:** GitHub `https://github.com/963239327/pasteshield-secret-sanitizer`; VS Code Marketplace `https://marketplace.visualstudio.com/items?itemName=craftleaf-studio.pasteshield-ai-secret-sanitizer`; Chrome Web Store `https://chromewebstore.google.com/detail/ijnbemfmajeojenchanlfcjkgoaidnde`; Edge Add-ons `https://microsoftedge.microsoft.com/addons/detail/ffeejigoapcghpmgmenjmkgomhljignc`. Marked open source. The optional "Your MCP server" field stays empty (it wants a remote endpoint; ours is local stdio).
- **First comment (maker), facts for v1.2.16; the owner may rewrite it before launch:**
  > Hi Product Hunt! I'm the maker of PasteShield.
  >
  > I paste code, logs and .env files into ChatGPT, Claude and Cursor all day, and the API keys and database URLs go along with them. Replacing them with *** by hand is slow, and the AI then can't tell which value is which.
  >
  > PasteShield swaps each secret for a numbered placeholder such as <OPENAI_KEY_1> or <DB_URI_1> before the text leaves your machine. The AI still sees the structure, and when you copy its reply back, PasteShield puts the real values in again. The mapping stays in local memory: no account, no server, no telemetry.
  >
  > - VS Code, Cursor, Windsurf and VSCodium: sanitize the clipboard or a selection, restore the reply with one hotkey.
  > - Chrome and Edge add-on: masks secrets pasted into AI chat pages and shows the real values in the reply on your screen only.
  > - npx pasteshield (CLI), a local MCP server, and hooks for Claude Code, Cursor, Copilot CLI and Gemini CLI that mask what agents read.
  >
  > The core is free and MIT-licensed. Pro is $9 once ($29 for a team) for your own rules and company domains, multi-file context packs and audit reports.
  >
  > Product Hunt week: Pro is 40 % off with the code PRODUCTHUNT until Jan 4 ([Gumroad](https://stardustdemo.gumroad.com/l/pasteshield-pro/PRODUCTHUNT?utm_source=producthunt&utm_medium=launch&utm_campaign=pasteshield-ph)).
  >
  > What secrets do you worry about most when you paste into an AI?
- **Ready replies for launch day (owner):**
  - *Chrome says "Proceed with caution"?* Chrome's Enhanced Safe Browsing shows it for publishers new to the Chrome Web Store until Google trusts them, which Google says generally takes a few months and cannot be sped up ([Google help](https://support.google.com/chrome/answer/2664769)). It is not a malware finding; Edge Add-ons shows no such notice, and the extension runs locally with no telemetry. Never promise a date (#112).
