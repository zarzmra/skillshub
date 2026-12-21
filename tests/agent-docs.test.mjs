import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { SOURCES, INDEX_ONLY, generate, check, findBrokenLinks } from '../scripts/generate-agent-docs.mjs';

const root = new URL('..', import.meta.url).pathname;

test('agent docs exist, are current and reference only real sources', () => {
  assert.deepEqual(check(root), []);
  const index = readFileSync(join(root, 'llms.txt'), 'utf8');
  for (const [, path] of SOURCES) assert.ok(index.includes(path), path);
  assert.match(index, /not implemented/);
});

test('official skill has valid frontmatter and honest limits', () => {
  const skill = readFileSync(join(root, 'skills/skillshub/SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: skillshub\ndescription: .+\n---/);
  assert.match(skill, /501/);
  assert.match(skill, /not that the skill is safe/);
});

test('stale detection: editing a canonical source fails check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skillshub-docs-'));
  writeFileSync(join(dir, 'package.json'), '{"version":"0.1.0"}');
  for (const [, path] of [...SOURCES, ...INDEX_ONLY]) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), `# ${path}\n`);
  }
  for (const [f, c] of Object.entries(generate(dir))) writeFileSync(join(dir, f), c);
  assert.deepEqual(check(dir), []);
  writeFileSync(join(dir, 'docs/PROJECT_STATUS.md'), '# changed\n');
  assert.deepEqual(check(dir).sort(), ['llms-full.txt', 'llms.txt']);
});

test('llms.txt indexes implementation, landing and outreach without consolidating them', () => {
  const index = readFileSync(join(root, 'llms.txt'), 'utf8');
  const full = readFileSync(join(root, 'llms-full.txt'), 'utf8');
  for (const [, path] of INDEX_ONLY) {
    assert.ok(index.includes(path), path);
    assert.ok(!full.includes(`<!-- source: ${path} -->`), path);
  }
  assert.match(index, /not a Git commit SHA/);
  assert.match(index, /No generation date/);
});

test('local link validation: valid, relative, missing file and missing anchor', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skillshub-links-'));
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'README.md'), '# Title\n\n[ok](docs/guide.md#setup) [ext](https://example.com/x) `[code](nope.md)`\n');
  writeFileSync(join(dir, 'docs/guide.md'), '# Guide\n\n## Setup\n\n[back](../README.md#title)\n');
  assert.deepEqual(findBrokenLinks(dir, ['README.md', 'docs/guide.md']), []);
  writeFileSync(join(dir, 'docs/guide.md'), '# Guide\n\n## Setup\n\n[gone](missing.md) [bad anchor](../README.md#nope) [self](#setup)\n');
  const broken = findBrokenLinks(dir, ['README.md', 'docs/guide.md']);
  assert.deepEqual(broken.map(b => [b.target, b.reason]), [
    ['missing.md', 'missing file'],
    ['../README.md#nope', 'missing anchor'],
  ]);
});

test('canonical documents have no broken local links', () => {
  assert.deepEqual(findBrokenLinks(root), []);
});
