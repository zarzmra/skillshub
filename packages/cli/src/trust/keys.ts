import { createPublicKey, KeyObject, sign, verify } from 'node:crypto';
import { canonicalize, sha256Hex } from './canonical.js';
import { fail } from './errors.js';

// Domain separation: each kind of signature covers a different prefix. The
// v2 bundle signature, which cannot change, covers bare JSON and so always
// starts with '{'; none of these prefixes does. A signature made for one
// purpose therefore never verifies for another.
export const DOMAINS = {
  root: 'skillshub/trust/v1/root\n',
  index: 'skillshub/trust/v1/index\n',
  authorRotation: 'skillshub/trust/v1/author-rotation\n',
} as const;
export type Domain = keyof typeof DOMAINS;

export type PublicKeyEntry = { readonly keyId: string; readonly publicKey: string };
export type Signature = { readonly keyId: string; readonly signature: string };

export const KEY_ID = /^[a-f0-9]{64}$/;

/** SHA-256 of the SubjectPublicKeyInfo DER, in hex: OpenSSL gives the same value. */
export function keyIdOf(key: KeyObject): string {
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') fail('invalid_public_key', 'only Ed25519 public keys are accepted');
  return sha256Hex(key.export({ type: 'spki', format: 'der' }));
}
export function describeKey(key: KeyObject): PublicKeyEntry {
  return { keyId: keyIdOf(key), publicKey: key.export({ type: 'spki', format: 'der' }).toString('base64') };
}
/** The identifier is always recomputed from the key, never believed. */
export function loadKey({ keyId, publicKey }: PublicKeyEntry): KeyObject {
  let key: KeyObject;
  try { key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }); }
  catch { return fail('invalid_public_key'); }
  const actual = describeKey(key);
  if (actual.publicKey !== publicKey) fail('invalid_public_key', 'not in canonical form');
  if (actual.keyId !== keyId) fail('key_id_mismatch', JSON.stringify(keyId));
  return key;
}
/** Identifier of a key in PEM, the format that v2 manifests carry. */
export function keyIdFromPem(pem: string): string {
  let key: KeyObject;
  try { key = createPublicKey(pem); } catch { return fail('invalid_public_key'); }
  return keyIdOf(key);
}

function message(domain: Domain, payload: unknown) { return Buffer.from(DOMAINS[domain] + canonicalize(payload)); }

export function signPayload(domain: Domain, payload: unknown, privateKey: KeyObject): Signature {
  const keyId = keyIdOf(createPublicKey(privateKey));
  return { keyId, signature: sign(null, message(domain, payload), privateKey).toString('base64url') };
}
export function verifyPayload(domain: Domain, payload: unknown, signature: string, key: KeyObject): boolean {
  const bytes = Buffer.from(signature, 'base64url');
  // One spelling per signature: the decoder ignores what it does not know.
  if (bytes.length !== 64 || bytes.toString('base64url') !== signature) return false;
  return verify(null, message(domain, payload), key, bytes);
}
