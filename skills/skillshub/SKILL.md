---
name: skillshub
description: Discover, verify and install signed AI-agent skills with the SkillsHub CLI, and publish skills when authorized. Use when a user asks to find, inspect, install, fork or publish an agent skill via SkillsHub.
---

# SkillsHub

SkillsHub is an open registry of agent skills with signed manifests, per-file SHA-256 integrity and immutable versions. It does not execute skills. Read `docs/PROJECT_STATUS.md` in the repository before claiming a capability: identity, approval, PostgreSQL and payments are specified, not implemented; several endpoints return `501 authentication_not_available`.

## Verify state first

```bash
git clone https://github.com/zarzmra/skillshub-mvp.git
cd skillshub-mvp && npm ci
npm run dev:cli -- --help
npm run dev:control-plane   # local registry at http://localhost:8787
curl http://localhost:8787/healthz
curl http://localhost:8787/v1/registry/skills
curl "http://localhost:8787/v1/registry/skills/<name>?version=latest"
```

There is no publicly deployed registry today; the control plane is local and in-memory.

## Install and fork

Only approved skills with a signed v2 bundle install. The CLI verifies signature and integrity before writing and rejects unsafe paths and silent overwrites.

```bash
npm run dev:cli -- install <name>            # latest approved
npm run dev:cli -- install <name>@<semver>   # exact version
npm run dev:cli -- install <name> --dir <path> --force
npm run dev:cli -- fork <name> --out <path> --name <new-name>
```

Fork copies verified files, records `forkedFrom` provenance and drops the original signature. Seed/legacy v1 skills are rejected because they have no signed bundle — report that honestly instead of working around it.

## Publish (only with authorization and a valid key)

```bash
SKILLSHUB_API_KEY=<key> npm run dev:cli -- publish <path> --name <name> --version <semver>
```

Never put the key in files, manifests or logs. Today there is no HTTP way to mint a key (workspace/API-key endpoints return 501), and published skills stay `pending` until maintainer approval exists. Say so; do not simulate approval.

## Trust rules

- A valid signature proves provenance and integrity of that exact bundle, not that the skill is safe. Review content before use.
- Prefer exact SemVer pins; `latest` resolves to the latest approved version, else latest published.
- If an operation returns 401/501, stop and explain the missing identity layer; do not invent credentials or bypass verification.
