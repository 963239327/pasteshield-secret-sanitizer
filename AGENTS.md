# Working on PasteShield

- Read [docs/agent-traps.md](docs/agent-traps.md) before changing code, tests or release files.
- `npm run check` must pass before any push; unit coverage stays at 100 %.
- Releases: `node scripts/release.mjs bump X.Y.Z`, CHANGELOG entry in `vscode-extension/CHANGELOG.md`, push, green CI, then tag `vX.Y.Z`.
- After a tag that changes `.claude-plugin/`, `bin/` or `sanitizer-core.js`, move the buildwithclaude pin: a PR from the `963239327/buildwithclaude` fork setting our entry's `version` and `source.sha` (the tag's commit) in `davepoon/buildwithclaude` `.claude-plugin/marketplace.json`. Before the PR, validate and install it with `claude plugin` under a scratch `HOME`. If you skip it, say why in the release issue. A release does not move this pin (#114, #151).
