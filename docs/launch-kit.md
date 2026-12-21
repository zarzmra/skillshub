> **Documento histórico, no publicar.** Contiene afirmaciones de una etapa anterior que ya no describen el producto (aprobación owner/reviewer, checkout, fechas). Los materiales vigentes y honestos están en [OUTREACH.md](OUTREACH.md) y el estado real en [PROJECT_STATUS.md](PROJECT_STATUS.md).

# Launch kit — SkillsHub v0.1.0

Enlaces: repo https://github.com/zarzmra/skillshub-mvp · demo en README · sponsors https://github.com/sponsors/zarzmra

## Product Hunt
- Título: SkillsHub
- Tagline: Install signed AI agent skills without blind trust
- Descripción: Open-source registry + CLI for AI agent skills/MCP. Publish with Ed25519-signed manifests and integrity hashes, install/fork from the CLI, approve with distinct owner/reviewer, rollback from the control plane. Free local core; Pro/Cloud planned for team sync, analytics and premium marketplace.
- Primer comentario: Built this because installing agent skills today means trusting a repo blindly. SkillsHub signs manifests, checks integrity, and separates owner from reviewer before approval. MVP is honest: control plane runs in memory locally, Postgres/OAuth/Stripe are specified, not faked. Feedback on the trust model welcome.

## Hacker News / Show HN
Show HN: SkillsHub – signed manifests for installing AI agent skills
I built an open-source CLI + control plane for agent skills/MCP: Ed25519-signed manifests, integrity checks, immutable versions, distinct owner/reviewer approval, rollback. Local MVP, MIT. Demo and repo linked. Looking for critique on the trust model, not growth hacks.

## Reddit
r/SideProject / r/opensource: I made SkillsHub, an open-source registry for AI agent skills with signed manifests. CLI install/publish/fork, integrity verification, owner/reviewer approval. MIT, local MVP. What would make you trust a skill enough to install it?
r/LocalLLaMA: Signed skill manifests for local agents — install/fork with integrity checks instead of blind repo trust. Open source, feedback welcome.

## X/Twitter hilo
1. Installing an AI agent skill today = trusting a repo blindly. I built SkillsHub to fix that.
2. Publish with an Ed25519-signed manifest + integrity hash. Versions are immutable.
3. Owner and reviewer must be different people before approval. Rollback included.
4. CLI: install, publish, fork, badge. Control plane: workspaces, API keys, metrics.
5. Open Core: local CLI free forever (MIT). Pro/Cloud planned: team sync, analytics, premium marketplace.
6. Repo + demo in bio/README. Tell me what trust signal is missing.

## LinkedIn / Dev.to
Título: Why agent skills need signed manifests
Resumen: Skills are becoming packages. Packages need signatures, integrity, immutable versions and review separation. SkillsHub is my open-source MVP: CLI + control plane, MIT, honest limits (in-memory MVP, production spec included). Link al repo y demo.
