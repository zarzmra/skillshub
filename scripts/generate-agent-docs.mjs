#!/usr/bin/env node
// Deterministic generator for llms.txt / llms-full.txt from canonical docs.
// No network, no AI APIs, no timestamps: output depends only on source bytes.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOURCES = [
  ['Overview', 'README.md', 'What SkillsHub is, how it works, real status table, getting started'],
  ['Overview', 'docs/WHY_SKILLSHUB.md', 'Problem, purpose and vision'],
  ['Status', 'docs/PROJECT_STATUS.md', 'Available vs specified vs planned — read before claiming capabilities'],
  ['Trust', 'docs/TRUST_MODEL.md', 'Provenance, integrity, signatures, immutability and their limits'],
  ['Architecture', 'docs/architecture.md', 'General architecture overview'],
  ['Architecture', 'docs/technical-spec.md', 'Technical specification and contracts'],
  ['Architecture', 'docs/architecture/identity-and-access.md', 'Identity/access architecture (specified, not implemented)'],
  ['Architecture', 'docs/architecture/data-model.md', 'PostgreSQL data model (specified, not connected)'],
  ['Architecture', 'docs/architecture/api-contracts.md', 'HTTP contracts for auth, workspaces and API keys'],
  ['Architecture', 'docs/adr/0001-identity-provider.md', 'ADR: identity provider decision'],
  ['Architecture', 'docs/adr/0002-session-and-security-model.md', 'ADR: session and security model'],
  ['Roadmap', 'docs/ROADMAP.md', 'Priorities without invented dates'],
  ['Contributing', 'CONTRIBUTING.md', 'How to contribute, report bugs and open PRs'],
  ['Contributing', 'SECURITY.md', 'Security reporting policy'],
  ['Agents', 'AGENTS.md', 'Entry point and rules for coding agents'],
  ['Agents', 'skills/skillshub/SKILL.md', 'Official Agent Skill for using SkillsHub'],
];
// Linked from llms.txt for discovery, but not consolidated into llms-full.txt:
// useful context that would bloat the full file without being canonical spec.
export const INDEX_ONLY = [
  ['Trust', 'docs/architecture/trust-protocol.md', 'Trust protocol v1: signed root and index, threat model, key custody (implemented as a verifier; no production root)'],
  ['Architecture', 'docs/implementation/identity-phase-plan.md', 'Sequenced identity implementation plan (specified, not implemented)'],
  ['Demo', 'docs/landing.md', 'Public static demo description and screenshots'],
  ['Visibility', 'docs/OUTREACH.md', 'Prepared outreach materials (not published externally)'],
];
const RAW = 'https://raw.githubusercontent.com/zarzmra/skillshub-mvp/main/';


function stripCode(md) {
  return md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '')
           .replace(/`[^`\n]*`/g, '');
}
function headingSlugs(md) {
  const slugs = new Set(); const seen = new Map();
  for (const line of stripCode(md).split('\n')) {
    const m = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/); if (!m) continue;
    const base = m[1].toLowerCase().replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/\s+/g, '-');
    const n = seen.get(base) ?? 0; seen.set(base, n + 1);
    slugs.add(n ? `${base}-${n}` : base);
  }
  return slugs;
}
// Returns [{file, target, reason}] for broken local Markdown links/anchors.
// External URLs and code examples are ignored.
export function findBrokenLinks(root, files = [...SOURCES, ...INDEX_ONLY].map(([, path]) => path)) {
  const broken = []; const slugCache = new Map();
  for (const file of files) {
    const abs = join(root, file);
    if (!existsSync(abs)) { broken.push({ file, target: file, reason: 'missing document' }); continue; }
    const body = stripCode(readFileSync(abs, 'utf8'));
    for (const m of body.matchAll(/!?\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\s*\)/g)) {
      let target = m[1].replace(/^<|>$/g, '');
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue;
      const [rawPath, rawAnchor] = target.split('#', 2);
      let rel;
      try { rel = rawPath ? normalize(join(dirname(file), decodeURIComponent(rawPath))) : file; }
      catch { broken.push({ file, target, reason: 'invalid encoding' }); continue; }
      if (rel.startsWith('..')) { broken.push({ file, target, reason: 'escapes repository' }); continue; }
      if (!existsSync(join(root, rel))) { broken.push({ file, target, reason: 'missing file' }); continue; }
      if (rawAnchor && rel.endsWith('.md')) {
        if (!slugCache.has(rel)) slugCache.set(rel, headingSlugs(readFileSync(join(root, rel), 'utf8')));
        let anchor; try { anchor = decodeURIComponent(rawAnchor).toLowerCase(); } catch { anchor = rawAnchor; }
        if (!slugCache.get(rel).has(anchor)) broken.push({ file, target, reason: 'missing anchor' });
      }
    }
  }
  return broken;
}

export function generate(root) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const docs = SOURCES.map(([cat, path, desc]) => {
    const abs = join(root, path);
    if (!existsSync(abs)) throw new Error(`missing canonical source: ${path}`);
    return { cat, path, desc, body: readFileSync(abs, 'utf8').trimEnd() };
  });
  const hash = createHash('sha256').update(docs.map(d => d.path + '\0' + d.body).join('\0')).digest('hex');
  const meta = `Generated by scripts/generate-agent-docs.mjs — do not edit by hand. Version: ${pkg.version}. Consolidated sources: ${docs.length} canonical documents (llms.txt also links ${INDEX_ONLY.length} index-only documents, not consolidated). Source-content SHA-256: ${hash}. This hash is SHA-256 over the ordered consolidated sources (path, NUL, trimmed body, NUL-joined); it identifies that exact source content, it is not a Git commit SHA and cannot embed the commit containing this file. No generation date is included: a timestamp would break deterministic, reproducible output and proves nothing about content. Verify with npm run docs:agents:check (regenerates and compares byte-for-byte); to tie an artifact to a commit, check it out at that commit (git show <commit>:llms.txt) and run the same check there.`;
  let index = `# SkillsHub\n\n> Open registry of AI-agent skills: discover skills, verify trust (signed manifests, SHA-256 integrity, immutable versions), install anywhere. Identity, approval, PostgreSQL and payments are specified, not implemented — see PROJECT_STATUS.\n\n${meta}\n`;
  const combined = [...docs];
  for (const [cat, path, desc] of INDEX_ONLY) {
    if (!existsSync(join(root, path))) throw new Error(`missing index-only document: ${path}`);
    const at = combined.map((d, i) => [d, i]).filter(([d]) => d.cat === cat).pop();
    combined.splice(at ? at[1] + 1 : combined.length, 0, { cat, path, desc });
  }
  let last = '';
  for (const d of combined) {
    if (d.cat !== last) { index += `\n## ${d.cat}\n\n`; last = d.cat; }
    index += `- [${d.path}](${RAW}${d.path}): ${d.desc}\n`;
  }
  index += `\n## Full context\n\n- [llms-full.txt](${RAW}llms-full.txt): consolidated canonical documentation in one file\n`;
  const full = `# SkillsHub — consolidated documentation for agents\n\n${meta}\n\nCanonical sources, in order:\n${docs.map(d => `- ${d.path}`).join('\n')}\n` +
    docs.map(d => `\n\n---\n\n<!-- source: ${d.path} -->\n\n${d.body}\n`).join('');
  return { 'llms.txt': index, 'llms-full.txt': full };
}

export function check(root) {
  const out = generate(root);
  const stale = Object.entries(out).filter(([f, c]) =>
    !existsSync(join(root, f)) || readFileSync(join(root, f), 'utf8') !== c).map(([f]) => f);
  return [...stale, ...findBrokenLinks(root).map(b => `broken-link:${b.file}->${b.target} (${b.reason})`)];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--check')) {
    const stale = check(root);
    if (stale.length) { console.error(`stale agent docs: ${stale.join(', ')} — run npm run docs:agents`); process.exit(1); }
    console.log('agent docs up to date');
  } else {
    for (const [f, c] of Object.entries(generate(root))) writeFileSync(join(root, f), c);
    console.log('generated llms.txt and llms-full.txt');
  }
}
