#!/usr/bin/env node
import { Command } from 'commander';
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { chmod, link, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { registerTrustCommands } from './trust/commands.js';

// Never the current directory: the signing key would be written into the
// project. HOME is not set on Windows, and it can be empty or relative.
function skillshubHome() {
  const home = [process.env.HOME, homedir(), userInfo().homedir].find(path => path && isAbsolute(path));
  if (!home) throw new Error('home_directory_not_found: set HOME to an absolute path');
  return join(home, '.skillshub');
}
const REGISTRY = (process.env.REGISTRY_URL || 'http://localhost:8787').replace(/\/$/, '');
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 1000;
const IGNORED_NAMES = new Set(['.git', 'node_modules', '.skillshub']);

type SkillFile = { path: string; integrity: string; size: number };
type Manifest = {
  manifestVersion?: number; name: string; version: string; description?: string; license?: string;
  repository?: string; dependencies?: string[]; entry?: string; files?: SkillFile[];
  forkedFrom?: { name: string; version: string; integrity?: string };
  integrity?: string; signature?: string; publicKey?: string; status?: string;
};
// Text from the registry must not control the terminal.
function printable(text: unknown) { return String(text).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '\ufffd'); }
type ContentFile = { path: string; contentBase64: string };

function sha256(data: Buffer | string) { return `sha256-${createHash('sha256').update(data).digest('hex')}`; }
// Canonical file order, covered by hashes and signatures. The locale is fixed
// so the result does not depend on the system language. Keep in sync with the
// control plane.
function comparePaths(a: string, b: string) { return a.localeCompare(b, 'en') || (a < b ? -1 : a > b ? 1 : 0); }
function sortedFiles(files: SkillFile[]) { return [...files].sort((a, b) => comparePaths(a.path, b.path)); }
function bundleIntegrity(files: SkillFile[]) { return sha256(JSON.stringify(sortedFiles(files))); }
function unsignedManifest(m: Manifest) {
  if (m.manifestVersion === 2) return {
    manifestVersion: 2, name: m.name, version: m.version, description: m.description,
    license: m.license, repository: m.repository, entry: m.entry,
    dependencies: m.dependencies || [], files: sortedFiles(m.files || []),
    forkedFrom: m.forkedFrom, integrity: m.integrity,
  };
  // Legacy v1 signature payload, kept only so old manifests still verify.
  return { name: m.name, version: m.version, repository: m.repository, entry: m.entry, integrity: m.integrity, dependencies: m.dependencies || [] };
}
// Same documented format as the registry: lowercase, 1-64 chars,
// alphanumerics plus '.', '_' or '-', no '/' and no '..', so a name can
// never break registry routes or the install destination.
function validName(name: unknown): name is string {
  return typeof name === 'string' && /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(name) && !name.includes('..') && !DEVICE_NAME.test(name);
}
// Strict SemVer 2.0.0. 'latest' is only a resolution selector when reading,
// never a publishable version.
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
function validVersion(version: unknown): version is string {
  return typeof version === 'string' && version.length <= 128 && version !== 'latest' && SEMVER_PATTERN.test(version);
}
// Portable relative paths only. Besides traversal, reject what another
// system would write somewhere else, could not write, or would show as
// something different: ':' (NTFS streams), <>"|?*, control, invisible and
// bidirectional characters, segments ending in '.' or ' ' and Windows device
// names. '.git' (and its Windows short name) could make git run commands.
// Keep in sync with safePath() in the control plane.
const UNSAFE_CHARACTERS = /[\\:<>"|?*\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;
const DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9¹²³])(\.|$)/i;
function safeRelativePath(path: unknown): path is string {
  if (typeof path !== 'string' || !path || path.length > 1000 || UNSAFE_CHARACTERS.test(path)) return false;
  if (path.startsWith('/') || path.toLowerCase() === 'skillshub.json') return false;
  return path.split('/').length <= 32 && path.split('/').every(part => part && part !== '.' && part !== '..'
      && part.length <= 255 && !/[. ]$/.test(part) && !DEVICE_NAME.test(part) && !/^(\.git|git~\d+)$/i.test(part));
}
// Two paths that a case-insensitive file system would merge ('A' and 'a'), or
// a file where another path needs a directory ('a' and 'a/b').
function hasPathConflict(paths: string[]) {
  const key = (path: string) => path.normalize('NFC').toLowerCase();
  const files = new Set(paths.map(key));
  return files.size !== paths.length || paths.some(path => {
    const parts = key(path).split('/');
    return parts.some((_, i) => i > 0 && files.has(parts.slice(0, i).join('/')));
  });
}
// Published versions are immutable, so a secret published by mistake cannot
// be withdrawn: refuse the usual credential files instead of uploading them.
const CREDENTIAL_NAMES = new Set(['.npmrc', '.netrc', '_netrc', '.pypirc', '.git-credentials', '.pgpass', '.htpasswd', '.envrc', 'credentials', 'credentials.json', 'publisher.json']);
const CREDENTIAL_DIRECTORIES = new Set(['.env', '.aws', '.ssh', '.gnupg', '.kube', '.docker']);
function isCredentialFile(path: string) {
  const parts = path.toLowerCase().split('/');
  const name = parts.pop() as string;
  if (parts.some(part => CREDENTIAL_DIRECTORIES.has(part))) return true;
  if (/^\.env\.(example|sample|template)$|^(example|sample|template)\.env$/.test(name)) return false;
  return CREDENTIAL_NAMES.has(name) || /^\.env(\..+)?$|\.env$/.test(name)
    || (/^id_(rsa|dsa|ecdsa|ed25519)([._-].*)?$/.test(name) && !name.endsWith('.pub'))
    || /\.(pem|key|p12|pfx|ppk|jks|keystore|kdbx)$|\.tfstate(\.|$)/.test(name);
}
// The API key travels in a header: only over https, or to this machine.
function assertKeyTransport(key: string) {
  // fetch would print the key in its own error message.
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error('invalid_api_key_format: SKILLSHUB_API_KEY has spaces, line breaks or characters that a header cannot carry');
  const url = new URL(REGISTRY);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new Error(`insecure_registry_url: refusing to send SKILLSHUB_API_KEY over ${url.protocol}// to ${url.hostname}; use https`);
}
function validateFileList(files: unknown): SkillFile[] {
  if (!Array.isArray(files) || files.length === 0) throw new Error('unverifiable_skill_content: manifest has no signed file list');
  if (files.length > MAX_FILES) throw new Error('too_many_files');
  const seen = new Set<string>(); let total = 0;
  for (const file of files as SkillFile[]) {
    if (!file || !safeRelativePath(file.path)) throw new Error(`unsafe_file_path: ${JSON.stringify((file as SkillFile)?.path)}`);
    if (seen.has(file.path)) throw new Error(`duplicate_file_path: ${file.path}`);
    seen.add(file.path);
    if (!/^sha256-[a-f0-9]{64}$/.test(file.integrity || '')) throw new Error(`invalid_file_integrity: ${file.path}`);
    if (Object.keys(file).some(key => !['path', 'integrity', 'size'].includes(key))) throw new Error(`invalid_file_entry: ${file.path}`);
    if (!Number.isInteger(file.size) || file.size < 0 || file.size > MAX_FILE_BYTES) throw new Error(`invalid_file_size: ${file.path}`);
    total += file.size;
  }
  if (total > MAX_TOTAL_BYTES) throw new Error('skill_bundle_too_large');
  if (hasPathConflict([...seen])) throw new Error('conflicting_file_paths');
  return sortedFiles(files as SkillFile[]);
}
function verifyInstallableManifest(m: Manifest): SkillFile[] {
  if (!m || !validName(m.name)) throw new Error('invalid_skill_name');
  if (m.status !== 'approved') throw new Error(`skill_not_approved: status is ${JSON.stringify(m.status ?? 'missing')}`);
  if (m.manifestVersion !== 2) throw new Error('unverifiable_skill_content: legacy manifest has no signed content bundle; republish it with the current CLI');
  if (!validVersion(m.version)) throw new Error('invalid_skill_version');
  if (!m.signature || !m.publicKey) throw new Error('unsigned_manifest: signature and publicKey are required');
  if (!/^sha256-[a-f0-9]{64}$/.test(m.integrity || '')) throw new Error('invalid_manifest_integrity');
  const files = validateFileList(m.files);
  if (!m.entry || !files.some(file => file.path === m.entry)) throw new Error('entry_not_in_bundle');
  if (bundleIntegrity(files) !== m.integrity) throw new Error('bundle_integrity_mismatch');
  let ok = false;
  try {
    const key = typeof m.publicKey === 'string' ? createPublicKey(m.publicKey) : undefined;
    const signature = Buffer.from(m.signature, 'base64url');
    ok = key?.asymmetricKeyType === 'ed25519' && signature.length === 64
      && verify(null, Buffer.from(JSON.stringify(unsignedManifest(m))), key, signature);
    // Without whatever text came around them.
    m.publicKey = key?.export({ type: 'spki', format: 'pem' }).toString();
    m.signature = signature.toString('base64url');
  } catch { ok = false; }
  if (!ok) throw new Error('invalid_manifest_signature');
  return files;
}
// The largest honest reply is a 5 MiB bundle in base64.
const MAX_RESPONSE_BYTES = 12 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;
async function request(path: string, init?: RequestInit) {
  let response: Response;
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    response = await fetch(`${REGISTRY}${path}`, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) break; // leaving the loop cancels the download
      chunks.push(chunk);
    }
  } catch (error) { throw new Error(`registry_unreachable: ${error instanceof Error ? error.message : String(error)}`); }
  if (size > MAX_RESPONSE_BYTES) throw new Error(`registry_response_too_large: more than ${MAX_RESPONSE_BYTES} bytes`);
  const text = Buffer.concat(chunks).toString('utf8');
  let body: any;
  try { body = text ? JSON.parse(text) : {}; }
  catch { throw new Error(`invalid_registry_response: ${response.status} non-JSON body`); }
  if (!response.ok) throw new Error(`${response.status}: ${JSON.stringify(body).slice(0, 500)}`);
  return body;
}
async function fetchVerifiedBundle(skill: string): Promise<{ manifest: Manifest; files: Array<{ path: string; data: Buffer }> }> {
  // Accepts <name> or <name>@<version>; without a version the registry
  // resolves its documented latest policy (latest approved, else latest).
  const at = skill.lastIndexOf('@');
  const name = at > 0 ? skill.slice(0, at) : skill;
  const version = at > 0 ? skill.slice(at + 1) : undefined;
  if (!validName(name)) throw new Error('invalid_skill_name');
  if (version !== undefined && version !== 'latest' && !validVersion(version)) throw new Error('invalid_skill_version');
  const query = version ? `?version=${encodeURIComponent(version)}` : '';
  const result = await request(`/v1/registry/skills/${encodeURIComponent(name)}${query}`);
  const manifest = result?.manifest as Manifest;
  const expected = verifyInstallableManifest(manifest);
  // 'latest' is a selector: the registry resolves it to a real SemVer,
  // which is then used verbatim for the exact content request below.
  if (manifest.name !== name || (version && version !== 'latest' && manifest.version !== version)) throw new Error('manifest_version_mismatch');
  // Content is requested for exactly the manifest's version, and must echo it.
  const content = await request(`/v1/registry/skills/${encodeURIComponent(name)}/content?version=${encodeURIComponent(manifest.version)}`);
  if (content?.name !== manifest.name || content?.version !== manifest.version || content?.integrity !== manifest.integrity) throw new Error('content_version_mismatch');
  return { manifest, files: verifiedContent(content, expected) };
}
// Every file listed in the signed manifest, and nothing else, with its hash.
function verifiedContent(content: { files?: unknown }, expected: SkillFile[]): Array<{ path: string; data: Buffer }> {
  if (!Array.isArray(content?.files)) throw new Error('invalid_registry_response: content bundle missing');
  const byPath = new Map<string, Buffer>();
  for (const item of content.files as ContentFile[]) {
    if (!item || !safeRelativePath(item.path) || typeof item.contentBase64 !== 'string') throw new Error(`unsafe_file_path: ${JSON.stringify(item?.path)}`);
    if (byPath.has(item.path)) throw new Error(`duplicate_file_path: ${item.path}`);
    byPath.set(item.path, Buffer.from(item.contentBase64, 'base64'));
  }
  if (byPath.size !== expected.length) throw new Error('bundle_file_count_mismatch');
  const files = expected.map(meta => {
    const data = byPath.get(meta.path);
    if (!data) throw new Error(`bundle_file_missing: ${meta.path}`);
    if (data.length !== meta.size || sha256(data) !== meta.integrity) throw new Error(`file_integrity_mismatch: ${meta.path}`);
    return { path: meta.path, data };
  });
  return files;
}
async function assertDestinationAvailable(destination: string, force: boolean) {
  if (!existsSync(destination)) return;
  const info = await stat(destination);
  if (!info.isDirectory()) throw new Error(`destination_exists_not_directory: ${destination}`);
  if ((await readdir(destination)).length > 0 && !force) {
    throw new Error(`destination_not_empty: ${destination} (pass --force to replace it)`);
  }
  if (force) assertReplaceable(destination);
}
// Replacing a directory that contains the current one (or the signing key)
// would take unrelated work with it.
function assertReplaceable(destination: string) {
  const inside = (path: string) => { const rel = relative(realpathSync(destination), path); return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)); };
  if (inside(realpathSync(process.cwd()))) throw new Error(`destination_contains_current_directory: ${destination}`);
  const home = skillshubHome();
  if (existsSync(home) && inside(realpathSync(home))) throw new Error(`destination_contains_signing_key: ${destination}`);
}
// Undoes an unfinished install when the user interrupts it.
let undoOnInterrupt: (() => void) | undefined;
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
  process.on(signal, () => {
    try { undoOnInterrupt?.(); }
    catch (error) { console.error(printable(`Could not restore the previous install: ${error instanceof Error ? error.message : String(error)}`)); }
    process.exit(code);
  });
}
// Writes to a staging directory and then swaps. Everything here is
// synchronous on purpose: a signal is only handled between steps that await,
// so it can never find the directories half swapped. With --force the previous
// install is kept as a backup until commit(); rollback() puts it back.
async function writeBundle(destination: string, files: Array<{ path: string; data: Buffer }>, manifest: Manifest, force: boolean) {
  await assertDestinationAvailable(destination, force);
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true });
  const staging = join(parent, `.skillshub-staging-${randomUUID()}`);
  const backup = join(parent, `.skillshub-backup-${randomUUID()}`);
  let backedUp = false;
  const restore = () => {
    if (!backedUp) return;
    try { renameSync(backup, destination); backedUp = false; }
    catch (error) { throw new Error(`restore_failed: the previous install is in ${backup} (${error instanceof Error ? error.message : String(error)})`); }
  };
  const rollback = () => {
    undoOnInterrupt = undefined;
    // Renamed first: deleting can fail halfway, and must not stop the restore.
    renameSync(destination, staging);
    restore();
    rmSync(staging, { recursive: true, force: true });
  };
  try {
    mkdirSync(staging);
    for (const file of files) {
      const target = resolve(staging, ...file.path.split('/'));
      if (!target.startsWith(staging + sep)) throw new Error(`unsafe_file_path: ${file.path}`);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.data, { flag: 'wx' });
    }
    writeFileSync(join(staging, 'skillshub.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    if (existsSync(destination)) {
      // Without --force only an empty directory may go: rmdir refuses any other.
      if (force) { renameSync(destination, backup); backedUp = true; }
      else rmdirSync(destination);
    }
    try { renameSync(staging, destination); }
    catch (error) { restore(); throw error; }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  undoOnInterrupt = rollback;
  return {
    commit() {
      // From here on the new install stays; only the backup is left to remove.
      undoOnInterrupt = undefined;
      if (backedUp) rmSync(backup, { recursive: true, force: true });
    },
    rollback,
  };
}
async function collectSourceFiles(source: string): Promise<Array<{ path: string; data: Buffer }>> {
  const files: Array<{ path: string; data: Buffer }> = [];
  let total = 0;
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      // '.git' is a file in worktrees and submodules.
      if (IGNORED_NAMES.has(entry.name.toLowerCase())) continue;
      const full = join(dir, entry.name);
      const rel = relative(source, full).split(sep).join('/');
      if (entry.isSymbolicLink()) throw new Error(`symlink_not_allowed: ${rel}`);
      if (entry.isDirectory()) { await walk(full); continue; }
      if (!entry.isFile() || rel === 'skillshub.json') continue;
      if (!safeRelativePath(rel)) throw new Error(`unsafe_file_path: ${JSON.stringify(rel)}`);
      if (isCredentialFile(rel)) throw new Error(`credential_file_not_allowed: ${rel} (move it out of the skill directory; published versions cannot be withdrawn)`);
      const info = await lstat(full);
      if (info.size > MAX_FILE_BYTES) throw new Error(`file_too_large: ${rel}`);
      total += info.size;
      if (total > MAX_TOTAL_BYTES) throw new Error('skill_bundle_too_large');
      files.push({ path: rel, data: await readFile(full) });
    }
  }
  await walk(source);
  files.sort((a, b) => comparePaths(a.path, b.path));
  if (files.length === 0) throw new Error('empty_skill_directory: nothing to publish');
  if (files.length > MAX_FILES) throw new Error(`too_many_files: ${files.length} (the limit is ${MAX_FILES})`);
  if (hasPathConflict(files.map(file => file.path))) throw new Error('conflicting_file_paths: two paths differ only in case');
  return files;
}
async function readPublisherKeys(keysPath: string) {
  const keys = JSON.parse(await readFile(keysPath, 'utf8'));
  if (!keys.privateKey || !keys.publicKey) throw new Error('invalid_publisher_key_file');
  await chmod(keysPath, 0o600);
  return keys as { privateKey: string; publicKey: string };
}
async function publisherKeys() {
  const home = skillshubHome();
  await mkdir(home, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700).catch(() => undefined);
  const keysPath = join(home, 'publisher.json');
  if (existsSync(keysPath)) return readPublisherKeys(keysPath);
  const pair = generateKeyPairSync('ed25519');
  const keys = {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
  // Complete under another name, then linked: another publish running at the
  // same time sees either no key or a whole one, and both use the same.
  const temporary = join(home, `.publisher-${randomUUID()}.json`);
  await writeFile(temporary, JSON.stringify(keys, null, 2), { mode: 0o600, flag: 'wx' });
  try { await link(temporary, keysPath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { await rename(temporary, keysPath); return keys; }
  }
  await rm(temporary, { force: true });
  return readPublisherKeys(keysPath);
}

const program = new Command().name('skillshub').description('Install and publish signed AI agent skills').version('0.1.0', '-V, --cli-version', 'print the CLI version');

program.command('install <skill>')
  .option('--workspace <id>', 'workspace id for production controls')
  .option('--dir <path>', 'destination directory', '.skillshub/skills')
  .option('--force', 'replace an existing non-empty destination')
  .addHelpText('after', '\nExample:\n  skillshub install my-skill --workspace demo --dir ./skills')
  .action(async (skill, options) => {
    const { manifest, files } = await fetchVerifiedBundle(skill);
    const root = resolve(options.dir);
    const destination = resolve(root, manifest.name);
    if (!destination.startsWith(root + sep)) throw new Error('invalid_destination');
    // Only what was verified: the registry can add any other field.
    const verified: Manifest = { ...unsignedManifest(manifest), signature: manifest.signature, publicKey: manifest.publicKey, status: manifest.status };
    const installed = await writeBundle(destination, files, verified, Boolean(options.force));
    let activationRegistered = true;
    try {
      await request('/v1/activation', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ skill: manifest.name, version: manifest.version, workspaceId: options.workspace || null }) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The registry has no identity system yet and answers activation with
      // 501 authentication_not_available. The local install is real and
      // verified, so it stands; only the registration is unavailable. Any
      // other activation failure still rolls the install back.
      if (!message.includes('authentication_not_available')) {
        installed.rollback();
        throw new Error(`activation_failed_install_rolled_back: ${message}`);
      }
      activationRegistered = false;
    }
    installed.commit();
    console.log(`Installed ${manifest.name}@${manifest.version} (${files.length} files, integrity verified)`);
    console.log(`Path: ${destination}`);
    if (!activationRegistered) console.log('Activation not registered: the registry has no authenticated workspace identity yet (501 authentication_not_available).');
    if (options.workspace) console.log(`Share: ${REGISTRY}/w/${encodeURIComponent(options.workspace)}/badge`);
  });

program.command('publish [path]')
  .option('--name <name>')
  .option('--version <version>')
  .option('--repository <url>')
  .option('--description <text>')
  .option('--license <license>')
  .option('--entry <path>')
  .addHelpText('after', '\nExample:\n  skillshub publish ./my-skill --name my-skill')
  .action(async (path = '.', options) => {
    const source = resolve(path);
    if (!existsSync(source) || !(await stat(source)).isDirectory()) throw new Error(`skill_directory_not_found: ${source}`);
    let existing: Partial<Manifest> = {};
    const existingPath = join(source, 'skillshub.json');
    if (existsSync(existingPath)) {
      try { existing = JSON.parse(await readFile(existingPath, 'utf8')); }
      catch { throw new Error('invalid_existing_skillshub_json'); }
    }
    const collected = await collectSourceFiles(source);
    const entry = options.entry || existing.entry || (collected.some(f => f.path === 'SKILL.md') ? 'SKILL.md' : 'README.md');
    if (!safeRelativePath(entry) || !collected.some(f => f.path === entry)) throw new Error(`entry_not_found: ${entry}`);
    const name = options.name || existing.name || basename(source);
    if (!validName(name)) throw new Error('invalid_skill_name');
    const version = options.version || existing.version || '0.1.0';
    if (!validVersion(version)) throw new Error(`invalid_skill_version: ${version} (publish requires a SemVer version; 'latest' is only a resolution selector)`);
    const fileMeta: SkillFile[] = collected.map(file => ({ path: file.path, integrity: sha256(file.data), size: file.data.length }));
    const unsigned: Manifest = {
      manifestVersion: 2, name, version,
      description: options.description || existing.description,
      license: options.license || existing.license,
      repository: options.repository || existing.repository,
      entry, dependencies: existing.dependencies || [], files: fileMeta,
      forkedFrom: existing.forkedFrom, integrity: bundleIntegrity(fileMeta),
    };
    if (process.env.SKILLSHUB_API_KEY) assertKeyTransport(process.env.SKILLSHUB_API_KEY);
    const keys = await publisherKeys();
    const signature = sign(null, Buffer.from(JSON.stringify(unsignedManifest(unsigned))), keys.privateKey).toString('base64url');
    const manifest: Manifest = { ...unsigned, signature, publicKey: keys.publicKey };
    const result = await request('/v1/registry/skills', {
      method: 'POST', headers: { 'content-type': 'application/json', ...(process.env.SKILLSHUB_API_KEY ? { authorization: `Bearer ${process.env.SKILLSHUB_API_KEY}` } : {}) },
      body: JSON.stringify({ manifest, files: collected.map(file => ({ path: file.path, contentBase64: file.data.toString('base64') })) }),
    });
    const status = result?.skill?.status;
    if (status === 'pending') console.log(`Submitted ${name}@${version} for review — status: pending (not approved yet)`);
    else if (status === 'approved') console.log(`Published ${name}@${version} — status: approved`);
    else if (status === 'rejected') { console.log(`Submitted ${name}@${version} — status: rejected`); process.exitCode = 1; }
    else throw new Error(`invalid_registry_response: unknown publish status`);
    if (result.approvalUrl) console.log(printable(`Maintainer approval: ${result.approvalUrl}`));
  });

program.command('fork <skill>')
  .option('--workspace <id>', 'workspace id')
  .option('--out <path>', 'output path')
  .option('--name <name>', 'name for the fork')
  .option('--force', 'replace an existing non-empty destination')
  .addHelpText('after', '\nExample:\n  skillshub fork my-skill --out ./my-skill')
  .action(async (skill, options) => {
    const { manifest, files } = await fetchVerifiedBundle(skill);
    const target = resolve(options.out || `./${manifest.name}-fork`);
    const forkName = options.name || `${manifest.name}-fork`;
    if (!validName(forkName)) throw new Error('invalid_skill_name');
    const derived: Manifest = {
      manifestVersion: 2, name: forkName, version: '0.1.0',
      description: manifest.description, license: manifest.license, repository: manifest.repository,
      entry: manifest.entry, dependencies: manifest.dependencies || [], files: manifest.files,
      forkedFrom: { name: manifest.name, version: manifest.version, integrity: manifest.integrity },
      integrity: manifest.integrity,
      // No signature/publicKey: the original signature does not cover this derived manifest.
    };
    const forked = await writeBundle(target, files, derived, Boolean(options.force));
    forked.commit();
    let forkRegistered = true;
    try {
      await request('/v1/forks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: skill, workspaceId: options.workspace || null }) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Same 501 as activation: the local fork is real, only the hosted
      // registration is unavailable until identity exists.
      if (!message.includes('authentication_not_available')) {
        console.error(`Fork written to ${target}, but registering it failed: ${printable(message)}`);
        process.exitCode = 1;
        return;
      }
      forkRegistered = false;
    }
    console.log(`Forked ${skill} into ${target} (${files.length} files copied, provenance recorded, unsigned until you publish it)`);
    if (!forkRegistered) console.log('Fork not registered: the registry has no authenticated workspace identity yet (501 authentication_not_available).');
  });

// Separate from install, which does not read the static index yet.
registerTrustCommands(program, {
  validName, validVersion,
  verifyManifest: (manifest, content) => verifiedContent(content, verifyInstallableManifest(manifest)),
});

program.command('badge <workspace>')
  .description('Print the public workspace badge and maintainer invite link')
  .action((workspace) => console.log(`${REGISTRY}/w/${encodeURIComponent(workspace)}/badge`));

program.parseAsync().catch(error => { console.error(printable(error instanceof Error ? error.message : error)); process.exitCode = 1; });
