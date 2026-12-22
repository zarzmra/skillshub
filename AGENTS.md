# AGENTS.md — SkillsHub

Entry point for coding agents working in this repository. Human overview: [README.md](README.md). Machine index: [llms.txt](llms.txt); consolidated context: [llms-full.txt](llms-full.txt); reusable skill: [skills/skillshub/SKILL.md](skills/skillshub/SKILL.md).

## What this is

SkillsHub is an open registry/catalog of skills for AI agents: discover, verify provenance/integrity, install anywhere. It is not an agent and does not execute skills. Originally created by @zarzmra; MIT licensed.

## Read first, by task

- Current capabilities: [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) — then verify in code/tests before claiming anything works.
- Trust semantics and limits: [docs/TRUST_MODEL.md](docs/TRUST_MODEL.md). Signed is not synonymous with safe.
- Architecture: [docs/architecture.md](docs/architecture.md), [docs/technical-spec.md](docs/technical-spec.md).
- Identity (specified, NOT implemented): [docs/architecture/identity-and-access.md](docs/architecture/identity-and-access.md), [docs/architecture/data-model.md](docs/architecture/data-model.md), [docs/architecture/api-contracts.md](docs/architecture/api-contracts.md), ADRs in `docs/adr/`.
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## Repository map

- `packages/cli/src/index.ts` — CLI (`install`, `fork`, `publish`, `badge`).
- `packages/cli/src/trust/` — trust protocol v1 (`skillshub trust`): signed root and index, local trust state. Spec: [docs/architecture/trust-protocol.md](docs/architecture/trust-protocol.md). No production root key exists; never anchor a test key.
- `packages/control-plane/src/server.ts` — local in-memory registry server; no public deployment.
- `tests/*.test.mjs` — behavior evidence. `db/schema.sql` — PostgreSQL schema, not connected.
- `demo/` — static public demo. `docs/` — canonical documentation.

## Real state (verify before repeating)

CLI install/fork/publish with Ed25519-signed manifest v2 and SHA-256 integrity work against approved v2 bundles. Identity, sessions, workspaces, mintable API keys, maintainer approval, PostgreSQL persistence and payments are specified or blocked (`501 authentication_not_available`), not implemented. Seed/legacy v1 skills have no signed bundle and install/fork reject them.

## Commands

```bash
npm ci
npm run lint
npm run build
npm test
npm run dev:control-plane   # local registry, http://localhost:8787/healthz
npm run dev:cli -- --help
npm run docs:agents         # regenerate llms.txt + llms-full.txt
npm run docs:agents:check   # fail if generated agent docs are stale
```

## Rules

- Source of truth order: code + tests, then canonical docs, then generated agent indexes. Never edit `llms.txt`/`llms-full.txt` by hand; edit canonical docs and run `npm run docs:agents`.
- Do not present specified/planned features as available. Do not invent users, metrics, integrations or commands; verify CLI flags in `packages/cli/src/index.ts`.
- Never commit secrets, tokens or `.env` contents. Publish keys come from `SKILLSHUB_API_KEY` environment only.
- Do not weaken signature/integrity/path-traversal checks. Versions are immutable; `latest` is a selector, never a stored version.
- Keep changes scoped; update canonical docs and regenerate agent docs in the same PR when behavior or status changes.

## Agent-doc provenance

`llms.txt`/`llms-full.txt` carry a source-content SHA-256 over the ordered consolidated canonical sources. It identifies that exact content; it is not a Git commit SHA (a file cannot embed the commit that contains it) and no generation date is included, because a timestamp would break deterministic output. Verify freshness with `npm run docs:agents:check`; to tie an artifact to a commit, check out that commit and run the same check there. The check also validates local Markdown links and anchors in the canonical documents.
