import { createPublicKey } from 'node:crypto';
import { fail } from './errors.js';
import { object, pattern } from './metadata.js';

// The closed schema of a v2 manifest, as `publish` writes it. The signature
// covers only these fields, so any other one would travel inside a verified
// bundle without the author having signed it.

/** Covered by the author's signature. `dependencies` is signed as [] when absent. */
const SIGNED = ['manifestVersion', 'name', 'version', 'entry', 'files', 'integrity'];
const SIGNED_OPTIONAL = ['description', 'license', 'repository', 'dependencies', 'forkedFrom'];
/** The proof itself: not covered, so each has exactly one accepted spelling. */
const PROOF = ['signature', 'publicKey'];
/** Written by a registry about a skill, never by its author. They have no place in a bundle. */
export const REGISTRY_FIELDS = ['status', 'score', 'changelog'];

const CODE = 'invalid_manifest';
const text = (value: unknown, where: string) => { if (typeof value !== 'string') fail(CODE, `${where} must be text`); };

/** Shape only: names, paths, sizes, hashes and the signature are checked by the v2 verifier. */
export function checkManifest(value: unknown, label: string) {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const field of REGISTRY_FIELDS) if (Object.hasOwn(value, field)) fail('invalid_bundle', `${label} declares ${field}, which only a registry assigns`);
    if ((value as Record<string, unknown>).manifestVersion !== 2) fail('unsupported_manifest_version', label);
  }
  const manifest = object(value, [...SIGNED, ...PROOF], SIGNED_OPTIONAL, label, CODE);
  for (const field of ['name', 'version', 'entry', 'integrity', 'publicKey']) text(manifest[field], `${label}.${field}`);
  for (const field of ['description', 'license', 'repository']) if (manifest[field] !== undefined) text(manifest[field], `${label}.${field}`);
  if (manifest.dependencies !== undefined && !(Array.isArray(manifest.dependencies) && manifest.dependencies.every(item => typeof item === 'string'))) fail(CODE, `${label}.dependencies must be a list of names`);
  if (!Array.isArray(manifest.files)) fail(CODE, `${label}.files must be a list`);
  (manifest.files as unknown[]).forEach((file, i) => object(file, ['path', 'integrity', 'size'], [], `${label}.files[${i}]`, CODE));
  if (manifest.forkedFrom !== undefined) {
    const origin = object(manifest.forkedFrom, ['name', 'version'], ['integrity'], `${label}.forkedFrom`, CODE);
    for (const [field, item] of Object.entries(origin)) text(item, `${label}.forkedFrom.${field}`);
  }
  // Decoders skip what they do not know: text could hide next to the proof.
  const signature = pattern(manifest.signature, /^[A-Za-z0-9_-]{86}$/, `${label}.signature`, CODE);
  if (Buffer.from(signature, 'base64url').toString('base64url') !== signature) fail(CODE, `${label}.signature is not in canonical form`);
  let pem: string | undefined;
  try { pem = createPublicKey(manifest.publicKey as string).export({ type: 'spki', format: 'pem' }).toString(); } catch { fail(CODE, `${label}.publicKey`); }
  if (pem !== manifest.publicKey) fail(CODE, `${label}.publicKey is not in canonical form`);
}
