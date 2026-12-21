#!/usr/bin/env node
import { Command } from 'commander';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const HOME = join(process.env.HOME || '.', '.skillshub');
const REGISTRY = process.env.REGISTRY_URL || 'http://localhost:8787';

type Manifest = {
  name: string; version: string; description?: string; license?: string;
  repository?: string; dependencies?: string[]; entry?: string;
  integrity?: string; signature?: string; publicKey?: string;
};

async function ensureHome() { await mkdir(HOME, { recursive: true }); }
function cleanName(value: string) { return value.replace(/[^a-zA-Z0-9._/-]/g, ''); }
function unsignedManifest(m: Manifest) { return {name:m.name,version:m.version,repository:m.repository,entry:m.entry,integrity:m.integrity,dependencies:m.dependencies||[]}; }
function verifyManifest(m: Manifest) {
  if (!/^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?$/.test(m.name)) throw new Error('invalid_skill_name');
  if (m.signature && m.publicKey) {
    const ok = verify(null, Buffer.from(JSON.stringify(unsignedManifest(m))), m.publicKey, Buffer.from(m.signature,'base64url'));
    if (!ok) throw new Error('invalid_manifest_signature');
  }
}
async function request(path: string, init?: RequestInit) {
  const response = await fetch(`${REGISTRY}${path}`, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${response.status}: ${JSON.stringify(body)}`);
  return body;
}

const program = new Command().name('skillshub').description('Install and publish signed AI agent skills').version('0.1.0');

program.command('install <skill>')
  .option('--workspace <id>', 'workspace id for production controls')
  .option('--dir <path>', 'destination directory', '.skillshub/skills')
  .addHelpText('after', '\nExample:\n  skillshub install agentic-awesome-skills --workspace demo --dir ./skills')
  .action(async (skill, options) => {
    const result = await request(`/v1/registry/skills/${encodeURIComponent(cleanName(skill))}`);
    const manifest = result.manifest as Manifest;
    verifyManifest(manifest);
    const root = resolve(options.dir); const destination = resolve(root, manifest.name);
    if (!destination.startsWith(root + '/')) throw new Error('invalid_destination');
    await mkdir(destination, { recursive: true });
    await writeFile(join(destination, 'skillshub.json'), JSON.stringify(manifest, null, 2));
    if (manifest.entry) await writeFile(join(destination, 'README.md'), `# ${manifest.name}\n\n${manifest.description || ''}\n`);
    await request('/v1/activation', { method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({ skill: manifest.name, version: manifest.version, workspaceId: options.workspace || null }) });
    console.log(`Installed ${manifest.name}@${manifest.version}`);
    console.log(`Share: ${REGISTRY}/w/${options.workspace || 'demo'}/badge`);
  });

program.command('publish [path]')
  .option('--name <name>')
  .option('--version <version>')
  .option('--repository <url>')
  .addHelpText('after', '\nExample:\n  skillshub publish ./my-skill --name my-skill')
  .action(async (path = '.', options) => {
    await ensureHome();
    const source = resolve(path);
    const name = options.name || basename(source);
    const version = options.version || '0.1.0';
    const entry = 'README.md';
    const content = existsSync(join(source, entry)) ? await readFile(join(source, entry)) : Buffer.from(name);
    const integrity = `sha256-${createHash('sha256').update(content).digest('hex')}`;
    const keysPath = join(HOME, 'publisher.json');
    let keys: {privateKey: string; publicKey: string};
    if (existsSync(keysPath)) keys = JSON.parse(await readFile(keysPath, 'utf8'));
    else {
      const pair = generateKeyPairSync('ed25519');
      keys = { privateKey: pair.privateKey.export({type: 'pkcs8', format: 'pem'}).toString(), publicKey: pair.publicKey.export({type: 'spki', format: 'pem'}).toString() };
      await writeFile(keysPath, JSON.stringify(keys, null, 2), { mode: 0o600 });
    }
    const unsigned: Manifest = { name, version, repository: options.repository, entry, integrity, dependencies: [] };
    const payload = Buffer.from(JSON.stringify(unsignedManifest(unsigned)));
    const signature = sign(null, payload, keys.privateKey).toString('base64url');
    const manifest = {...unsigned, signature, publicKey: keys.publicKey};
    const result = await request('/v1/registry/skills', { method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({ manifest }) });
    console.log(`Published ${name}@${version}`);
    console.log(`Maintainer approval: ${result.approvalUrl}`);
  });

program.command('fork <skill>')
  .option('--workspace <id>', 'workspace id')
  .option('--out <path>', 'output path')
  .addHelpText('after', '\nExample:\n  skillshub fork agentic-awesome-skills --out ./my-skill')
  .action(async (skill, options) => {
    const result = await request(`/v1/registry/skills/${encodeURIComponent(cleanName(skill))}`);
    const target = resolve(options.out || `./${skill.replace('/', '-')}`);
    await mkdir(target, {recursive: true});
    await writeFile(join(target, 'skillshub.json'), JSON.stringify({...result.manifest, name: `${result.manifest.name}-fork`, version: '0.1.0'}, null, 2));
    await request('/v1/forks', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({source: skill, workspaceId: options.workspace || 'demo'})});
    console.log(`Forked ${skill} into ${target}`);
  });

program.command('badge <workspace>')
  .description('Print the public workspace badge and maintainer invite link')
  .action((workspace) => console.log(`${REGISTRY}/w/${encodeURIComponent(workspace)}/badge`));

program.parseAsync().catch(error => { console.error(error.message); process.exitCode = 1; });

