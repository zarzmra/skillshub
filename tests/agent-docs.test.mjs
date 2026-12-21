import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { SOURCES, generate, check } from '../scripts/generate-agent-docs.mjs';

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
  for (const [, path] of SOURCES) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), `# ${path}\n`);
  }
  for (const [f, c] of Object.entries(generate(dir))) writeFileSync(join(dir, f), c);
  assert.deepEqual(check(dir), []);
  writeFileSync(join(dir, 'docs/PROJECT_STATUS.md'), '# changed\n');
  assert.deepEqual(check(dir).sort(), ['llms-full.txt', 'llms.txt']);
});
