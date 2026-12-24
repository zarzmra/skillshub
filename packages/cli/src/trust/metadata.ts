import { canonicalize, Json, parseCanonical, sha256Hex } from './canonical.js';
import { fail } from './errors.js';
import { Domain, KEY_ID, loadKey, PublicKeyEntry, Signature, verifyPayload } from './keys.js';

// Formats of the root and the index. Schemas are closed: an unknown field is
// an error, so a signed document never holds something nobody looked at.

export type Role = { readonly threshold: number; readonly keys: readonly PublicKeyEntry[] };
export type Root = {
  readonly type: 'skillshub-root'; readonly formatVersion: 1;
  /** Increases by exactly one with each root. */
  readonly version: number;
  /** Generation of the index. Raising it discards every earlier index: only for a compromised index key. */
  readonly epoch: number;
  readonly expires: string;
  readonly root: Role; readonly index: Role;
};
export type VersionStatus = 'active' | 'yanked' | 'revoked';
export const REASONS = ['author_request', 'broken', 'key_compromise', 'legal', 'malicious', 'vulnerable'] as const;
export type IndexVersion = {
  readonly version: string;
  /** SHA-256 of the bundle file; its path is derived from it. */
  readonly digest: string; readonly size: number;
  /** `integrity` of the signed v2 manifest. */
  readonly integrity: string;
  readonly keyId: string; readonly status: VersionStatus;
  readonly reason?: typeof REASONS[number];
};
export type AuthorKey = PublicKeyEntry & {
  readonly authorization: { readonly type: 'initial' } | { readonly type: 'rotation'; readonly signature: string } | { readonly type: 'recovery' };
};
export type IndexSkill = {
  readonly name: string;
  /** Every key the name has had, oldest first. */
  readonly keys: readonly AuthorKey[];
  /** In publication order; entries are never removed. */
  readonly versions: readonly IndexVersion[];
};
export type Index = {
  readonly type: 'skillshub-index'; readonly formatVersion: 1;
  readonly epoch: number; readonly version: number;
  readonly issuedAt: string; readonly expires: string;
  readonly skills: readonly IndexSkill[];
};
export type Envelope<T> = { readonly signed: T; readonly signatures: readonly Signature[] };

/** The name and version rules live in the CLI; they are passed in, not repeated. */
export type IdentifierRules = { validName(name: unknown): boolean; validVersion(version: unknown): boolean };

export const MAX_ROOT_BYTES = 256 * 1024;
export const MAX_INDEX_BYTES = 16 * 1024 * 1024;
export const MAX_BUNDLE_BYTES = 12 * 1024 * 1024;
/** A stolen index key cannot sign an index that lasts forever. */
export const MAX_INDEX_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

type Fields = Record<string, unknown>;
export function object(value: unknown, required: string[], optional: string[], where: string, error = 'invalid_metadata'): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(error, `${where} must be an object`);
  const keys = Object.keys(value as object);
  for (const key of required) if (!keys.includes(key)) fail(error, `${where}.${key} is missing`);
  const unknown = keys.find(key => !required.includes(key) && !optional.includes(key));
  if (unknown !== undefined) fail(error, `${where} has an unknown field: ${JSON.stringify(unknown.slice(0, 80))}`);
  return value as Fields;
}
function list(value: unknown, where: string): unknown[] { return Array.isArray(value) ? value : fail('invalid_metadata', `${where} must be a list`); }
function counter(value: unknown, where: string): number {
  return Number.isSafeInteger(value) && (value as number) >= 1 ? value as number : fail('invalid_metadata', `${where} must be a positive integer`);
}
export function pattern(value: unknown, expected: RegExp, where: string, error = 'invalid_metadata'): string {
  return typeof value === 'string' && expected.test(value) ? value : fail(error, where);
}
/** One spelling per instant: UTC, whole seconds. */
export function timestamp(value: unknown, where: string): number {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(time) || new Date(time).toISOString().replace('.000Z', 'Z') !== value) fail('invalid_metadata', `${where} must look like 2026-01-31T00:00:00Z`);
  return time;
}
function publicKey(fields: Fields, where: string): PublicKeyEntry {
  const entry = { keyId: pattern(fields.keyId, KEY_ID, `${where}.keyId`), publicKey: pattern(fields.publicKey, /^[A-Za-z0-9+/=]{1,200}$/, `${where}.publicKey`) };
  loadKey(entry);
  return entry;
}
function ascending(values: string[], where: string) {
  if (values.some((value, i) => i > 0 && values[i - 1] >= value)) fail('invalid_metadata', `${where} must be unique and in order`);
}
function role(value: unknown, where: string) {
  const fields = object(value, ['threshold', 'keys'], [], where);
  const keys = list(fields.keys, `${where}.keys`).map((key, i) => publicKey(object(key, ['keyId', 'publicKey'], [], `${where}.keys[${i}]`), `${where}.keys[${i}]`));
  ascending(keys.map(key => key.keyId), `${where}.keys`);
  if (counter(fields.threshold, `${where}.threshold`) > keys.length) fail('invalid_metadata', `${where}.threshold is larger than its number of keys`);
  return keys;
}
export function checkRoot(value: unknown): Root {
  const fields = object(value, ['type', 'formatVersion', 'version', 'epoch', 'expires', 'root', 'index'], [], 'root');
  if (fields.type !== 'skillshub-root') fail('invalid_metadata', 'not a root');
  if (fields.formatVersion !== 1) fail('unsupported_format_version');
  counter(fields.version, 'root.version'); counter(fields.epoch, 'root.epoch'); timestamp(fields.expires, 'root.expires');
  const offline = role(fields.root, 'root.root').map(key => key.keyId);
  if (role(fields.index, 'root.index').some(key => offline.includes(key.keyId))) fail('key_used_for_two_roles');
  return value as Root;
}
/** What the previous author key signs to hand a name over to the next one. */
export function authorRotationPayload(name: string, previousKeyId: string, keyId: string) {
  return { type: 'skillshub-author-rotation', formatVersion: 1, name, previousKeyId, keyId };
}
function checkSkill(value: unknown, rules: IdentifierRules, position: number): IndexSkill {
  let where = `skills[${position}]`;
  const fields = object(value, ['name', 'keys', 'versions'], [], where);
  if (!rules.validName(fields.name)) fail('invalid_metadata', `${where}.name`);
  const name = fields.name as string; where = name;
  const keys = list(fields.keys, `${where}.keys`).map((item, i) => {
    const at = `${where}.keys[${i}]`;
    const key = object(item, ['keyId', 'publicKey', 'authorization'], [], at);
    const type = (key.authorization as Fields | null)?.type;
    object(key.authorization, type === 'rotation' ? ['type', 'signature'] : ['type'], [], `${at}.authorization`);
    if (i === 0 ? type !== 'initial' : type !== 'rotation' && type !== 'recovery') fail('invalid_metadata', `${at}.authorization.type`);
    return { ...publicKey(key, at), authorization: key.authorization as AuthorKey['authorization'] };
  });
  if (keys.length === 0) fail('invalid_metadata', `${where}.keys is empty`);
  if (new Set(keys.map(key => key.keyId)).size !== keys.length) fail('invalid_metadata', `${where}.keys repeats a key`);
  keys.forEach((key, i) => {
    if (key.authorization.type !== 'rotation') return;
    const previous = keys[i - 1];
    if (typeof key.authorization.signature !== 'string'
      || !verifyPayload('authorRotation', authorRotationPayload(name, previous.keyId, key.keyId), key.authorization.signature, loadKey(previous))) fail('invalid_author_rotation', name);
  });
  const seen = new Set<string>(); let newest = 0;
  for (const [i, item] of list(fields.versions, `${where}.versions`).entries()) {
    const at = `${where}.versions[${i}]`;
    const entry = object(item, ['version', 'digest', 'size', 'integrity', 'keyId', 'status'], ['reason'], at);
    if (!rules.validVersion(entry.version)) fail('invalid_metadata', `${at}.version`);
    if (seen.has(entry.version as string)) fail('version_reused', `${name}@${entry.version}`);
    seen.add(entry.version as string);
    pattern(entry.digest, /^[a-f0-9]{64}$/, `${at}.digest`); pattern(entry.integrity, /^sha256-[a-f0-9]{64}$/, `${at}.integrity`);
    if (counter(entry.size, `${at}.size`) > MAX_BUNDLE_BYTES) fail('invalid_metadata', `${at}.size`);
    const signer = keys.findIndex(key => key.keyId === entry.keyId);
    // Once a name has a new key, the previous one publishes nothing else.
    if (signer < newest) fail('invalid_metadata', `${at}.keyId`);
    newest = signer;
    if (entry.status === 'active' ? entry.reason !== undefined : !(entry.status === 'yanked' || entry.status === 'revoked') || !REASONS.includes(entry.reason as any)) fail('invalid_metadata', `${at}.status or reason`);
  }
  return value as IndexSkill;
}
export function checkIndex(value: unknown, rules: IdentifierRules): Index {
  const fields = object(value, ['type', 'formatVersion', 'epoch', 'version', 'issuedAt', 'expires', 'skills'], [], 'index');
  if (fields.type !== 'skillshub-index') fail('invalid_metadata', 'not an index');
  if (fields.formatVersion !== 1) fail('unsupported_format_version');
  counter(fields.epoch, 'index.epoch'); counter(fields.version, 'index.version');
  const lifetime = timestamp(fields.expires, 'index.expires') - timestamp(fields.issuedAt, 'index.issuedAt');
  if (lifetime <= 0 || lifetime > MAX_INDEX_LIFETIME_MS) fail('invalid_metadata', 'index.expires is not within 90 days of index.issuedAt');
  ascending(list(fields.skills, 'index.skills').map((skill, i) => checkSkill(skill, rules, i).name), 'index.skills');
  return value as Index;
}

function openEnvelope(bytes: Buffer, maxBytes: number): Envelope<unknown> {
  const fields = object(parseCanonical(bytes, maxBytes), ['signed', 'signatures'], [], 'document');
  const signatures = list(fields.signatures, 'signatures').map((item, i) => {
    const entry = object(item, ['keyId', 'signature'], [], `signatures[${i}]`);
    return { keyId: pattern(entry.keyId, KEY_ID, `signatures[${i}].keyId`), signature: pattern(entry.signature, /^[A-Za-z0-9_-]{86}$/, `signatures[${i}].signature`) };
  });
  ascending(signatures.map(item => item.keyId), 'signatures');
  return { signed: fields.signed, signatures };
}
/** Counts distinct keys of the role with a valid signature; others are ignored. */
function requireSignatures(domain: Domain, { signed, signatures }: Envelope<unknown>, { keys, threshold }: Role, error: string) {
  const known = signatures.flatMap(item => { const key = keys.find(candidate => candidate.keyId === item.keyId); return key ? [{ key, item }] : []; });
  if (known.length === 0) fail(error === 'invalid_root_signature' ? 'unknown_root_key' : 'unknown_index_key');
  const valid = known.filter(({ key, item }) => verifyPayload(domain, signed, item.signature, loadKey(key)));
  if (valid.length < threshold) fail(error, `${valid.length} valid of ${threshold} required`);
}
/** A root that is already trusted by other means: only its own consistency is checked. */
export function openTrustedRoot(bytes: Buffer): Root {
  const envelope = openEnvelope(bytes, MAX_ROOT_BYTES);
  const root = checkRoot(envelope.signed);
  requireSignatures('root', envelope, root.root, 'invalid_root_signature');
  return root;
}
/** The next root must be signed by the one already trusted and by itself. */
export function openNextRoot(bytes: Buffer, trusted: Root): Root {
  const envelope = openEnvelope(bytes, MAX_ROOT_BYTES);
  requireSignatures('root', envelope, trusted.root, 'invalid_root_signature');
  const next = checkRoot(envelope.signed);
  requireSignatures('root', envelope, next.root, 'invalid_root_signature');
  if (next.version !== trusted.version + 1) fail('root_version_mismatch', `expected ${trusted.version + 1}, got ${next.version}`);
  if (next.epoch < trusted.epoch) fail('root_epoch_rollback');
  return next;
}
/** The signature is checked before anything inside is interpreted. */
export function openIndex(bytes: Buffer, root: Root, rules: IdentifierRules): Index {
  const envelope = openEnvelope(bytes, MAX_INDEX_BYTES);
  requireSignatures('index', envelope, root.index, 'invalid_index_signature');
  const index = checkIndex(envelope.signed, rules);
  const reserved = new Set([...root.root.keys, ...root.index.keys].map(key => key.keyId));
  for (const skill of index.skills) if (skill.keys.some(key => reserved.has(key.keyId))) fail('key_used_for_two_roles', skill.name);
  return index;
}
/** Reads an index that was verified when it was stored. */
export function reopenIndex(bytes: Buffer, rules: IdentifierRules): Index { return checkIndex(openEnvelope(bytes, MAX_INDEX_BYTES).signed, rules); }
export function indexDigest(index: Index) { return sha256Hex(canonicalize(index)); }

const same = (a: unknown, b: unknown) => canonicalize(a as Json) === canonicalize(b as Json);
/**
 * Within an epoch the index only grows: names, keys and versions stay as they
 * were published. Only a status may change, and `revoked` is final.
 */
export function assertIndexSuccessor(previous: Index, next: Index) {
  const skills = new Map(next.skills.map(skill => [skill.name, skill]));
  for (const before of previous.skills) {
    const after = skills.get(before.name);
    if (!after) return fail('history_rewritten', `${before.name} was removed`);
    if (!same(after.keys.slice(0, before.keys.length), before.keys)) fail('history_rewritten', `keys of ${before.name}`);
    before.versions.forEach((old, i) => {
      const current = after.versions[i]; const label = `${before.name}@${old.version}`;
      if (!current || current.version !== old.version) return fail('history_rewritten', label);
      if (current.digest !== old.digest || current.integrity !== old.integrity || current.size !== old.size || current.keyId !== old.keyId) fail('version_reused', label);
      if (old.status === 'revoked' && current.status !== 'revoked') fail('revocation_undone', label);
    });
  }
}
/** `name@version` of what `previous` lists and `next` does not. */
export function removedVersions(previous: Index, next: Index): string[] {
  const kept = new Set(next.skills.flatMap(skill => skill.versions.map(entry => `${skill.name}@${entry.version}`)));
  return previous.skills.flatMap(skill => skill.versions.map(entry => `${skill.name}@${entry.version}`)).filter(label => !kept.has(label));
}
/**
 * For the maintainer who signs the first index of an epoch. Clients cannot
 * ask for this, because after a theft the last index they saw may be false.
 */
export function assertNewEpoch(previous: Index, next: Index, acceptRemoved: readonly string[] = []) {
  const removed = removedVersions(previous, next).filter(label => !acceptRemoved.includes(label));
  if (removed.length > 0) fail('published_version_removed', `${removed.slice(0, 20).join(', ')}; list it as revoked, or pass --accept-removed for each one`);
  for (const skill of previous.skills) for (const old of skill.versions) {
    const current = next.skills.find(item => item.name === skill.name)?.versions.find(item => item.version === old.version);
    if (current && current.digest !== old.digest) fail('version_reused', `${skill.name}@${old.version}`);
  }
}
