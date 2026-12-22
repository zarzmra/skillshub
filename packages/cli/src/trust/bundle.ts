import { canonicalize, parseCanonical, sha256Hex } from './canonical.js';
import { fail } from './errors.js';
import { keyIdFromPem } from './keys.js';
import { IndexVersion, MAX_BUNDLE_BYTES } from './metadata.js';

export type BundleFile = { path: string; data: Buffer };
/**
 * The verification of v2 manifests that the CLI already has: Ed25519
 * signature, bundle integrity, safe paths and the hash of every file.
 */
export type ManifestVerifier = (manifest: any, content: { files?: unknown }) => BundleFile[];

/** A bundle's address is its content, so it cannot be replaced in place. */
export function bundlePath(digest: string) { return `bundles/sha256/${digest.slice(0, 2)}/${digest}.json`; }

/**
 * The manifest travels as the exact text that was signed: v2 signatures cover
 * the order of its nested keys, which canonical JSON would change.
 */
export function encodeBundle(manifest: object, files: ReadonlyArray<{ path: string; contentBase64: string }>) {
  const { status, score, changelog, ...signed } = manifest as Record<string, unknown>; // assigned by a registry, never signed
  const bytes = Buffer.from(canonicalize({ type: 'skillshub-bundle', formatVersion: 1, manifest: JSON.stringify(signed), files }));
  return { bytes, digest: sha256Hex(bytes), size: bytes.length };
}

/** Reads and hashes; nothing from the bundle is ever executed or written. */
export function openBundle(bytes: Buffer, name: string, entry: IndexVersion, verifyManifest: ManifestVerifier) {
  const label = `${name}@${entry.version}`;
  if (bytes.length !== entry.size || sha256Hex(bytes) !== entry.digest) fail('bundle_digest_mismatch', label);
  const bundle = parseCanonical(bytes, MAX_BUNDLE_BYTES) as any;
  if (bundle?.type !== 'skillshub-bundle' || typeof bundle.manifest !== 'string' || Object.keys(bundle).length !== 4) fail('invalid_bundle', label);
  if (bundle.formatVersion !== 1) fail('unsupported_format_version');
  let manifest: any;
  try { manifest = JSON.parse(bundle.manifest); } catch { fail('invalid_bundle', label); }
  if (typeof manifest !== 'object' || manifest === null || JSON.stringify(manifest) !== bundle.manifest) fail('invalid_bundle', label);
  // Only the signed index decides whether a version can be used.
  if (manifest.status !== undefined) fail('invalid_bundle', `${label} declares its own status`);
  const files = verifyManifest({ ...manifest, status: 'approved' }, { files: bundle.files });
  if (manifest.name !== name || manifest.version !== entry.version) fail('bundle_identity_mismatch', label);
  if (manifest.integrity !== entry.integrity) fail('bundle_integrity_mismatch', label);
  if (keyIdFromPem(manifest.publicKey) !== entry.keyId) fail('bundle_key_mismatch', label);
  return { manifest, files };
}
