/**
 * The root this client trusts out of the box, as the exact bytes of its root
 * document, and the oldest index that this release accepts.
 *
 * It is null on purpose: the production root key does not exist yet, and only
 * its owner may create it (docs/architecture/trust-protocol.md, "Claves").
 * Until then every command fails closed unless the user anchors a root with
 * a fingerprint obtained elsewhere. Never put a test key here.
 */
export type Anchor = { readonly root: string; readonly minimum: { readonly epoch: number; readonly version: number } };
export const EMBEDDED_ANCHOR: Anchor | null = null;
