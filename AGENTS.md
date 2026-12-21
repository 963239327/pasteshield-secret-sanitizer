# Working on PasteShield

- Read [docs/agent-traps.md](docs/agent-traps.md) before changing code, tests or release files.
- `npm run check` must pass before any push; unit coverage stays at 100 %.
- Releases: `node scripts/release.mjs bump X.Y.Z`, CHANGELOG entry in `vscode-extension/CHANGELOG.md`, push, green CI, then tag `vX.Y.Z`.
