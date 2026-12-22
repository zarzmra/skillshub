import { EMBEDDED_ANCHOR, Anchor } from './anchor.js';
import { ManifestVerifier, openBundle } from './bundle.js';
import { sha256Hex } from './canonical.js';
import { fail } from './errors.js';
import { KEY_ID } from './keys.js';
import {
  assertIndexSuccessor, IdentifierRules, Index, indexDigest, IndexSkill, IndexVersion,
  MAX_INDEX_BYTES, openIndex, openNextRoot, openTrustedRoot, reopenIndex, Root, timestamp,
} from './metadata.js';
import { TrustSource } from './source.js';
import { Pin, State, StateStore } from './store.js';

export type TrustChecks = IdentifierRules & { verifyManifest: ManifestVerifier };
export type TrustOptions = { directory: string; checks: TrustChecks; now?: () => number; anchor?: Anchor | null };
type Minimum = { epoch: number; version: number };
export type ExternalRoot = { root: Buffer; fingerprint: string };
export type VerifyOptions = {
  /** For a version that is already locked or chosen on purpose. Never applies to `revoked`. */
  allowYanked?: boolean;
  /** Full identifier of an author key that replaces the pinned one without its signature. */
  acceptAuthorKey?: string;
};

/** A clock that is this far behind the index hides expired documents. */
const CLOCK_TOLERANCE_MS = 24 * 60 * 60 * 1000;
/** A root that expires sooner than this can be anchored, with a warning. */
const ROOT_EXPIRY_WARNING_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ROOT_UPDATES = 100;

/** Fingerprint of a root document: SHA-256 of its exact bytes. */
export function rootFingerprint(bytes: Buffer) { return sha256Hex(bytes); }
const older = (a: Minimum, b: Minimum) => a.epoch < b.epoch || (a.epoch === b.epoch && a.version < b.version);

export class TrustClient {
  readonly #store: StateStore; readonly #checks: TrustChecks; readonly #now: () => number; readonly #anchor: Anchor | null;
  constructor({ directory, checks, now = Date.now, anchor = EMBEDDED_ANCHOR }: TrustOptions) {
    this.#store = new StateStore(directory); this.#checks = checks; this.#now = now; this.#anchor = anchor;
  }

  /**
   * First use. Without `own` it uses the root embedded in this release. With
   * an external root, `minimum` is mandatory: the root and the index travel
   * together, so an old pair that has not expired looks valid on its own.
   */
  async initialize(own?: ExternalRoot, minimum?: Minimum) {
    const { result, state } = this.#prepare(own, minimum);
    return this.#store.exclusive(async () => {
      const condition = await this.#store.condition();
      if (condition !== 'uninitialized') fail(condition === 'ready' ? 'trust_state_already_initialized' : `trust_state_${condition}`, 'nothing was changed');
      await this.#store.create(state);
      return result;
    });
  }
  /**
   * After losing the state nothing local proves which index was the last one,
   * so the user must bring that number from somewhere else.
   */
  async recover(minimum: Minimum, own?: ExternalRoot) {
    const { result, state } = this.#prepare(own, minimum, true);
    return this.#store.exclusive(async () => {
      const condition = await this.#store.condition();
      if (condition === 'ready' || condition === 'uninitialized') fail('trust_state_not_lost', 'nothing was changed');
      const kept = await this.#store.setAside();
      await this.#store.save(state);
      return { ...result, kept };
    });
  }
  /** Every check of a starting point. It touches no file. */
  #prepare(own: ExternalRoot | undefined, asked: Partial<Minimum> | undefined, required = own !== undefined) {
    const { bytes, floor } = this.#anchorOf(own);
    if (required && (asked?.epoch === undefined || asked.version === undefined)) {
      fail('minimum_required', 'pass --minimum-epoch and --minimum-version with the numbers of the last index that the maintainers announce, obtained from another channel than the root and the index');
    }
    const minimum = (asked ?? floor) as Minimum;
    if (![minimum.epoch, minimum.version].every(value => Number.isSafeInteger(value) && value >= 1)) fail('invalid_minimum', 'epoch and version must be positive integers');
    const root = openTrustedRoot(bytes);
    const remaining = timestamp(root.expires, 'root.expires') - this.#now();
    if (remaining <= 0) fail('root_expired', `${root.expires}; get the current root and its fingerprint from the maintainers`);
    if (minimum.epoch < root.epoch) fail('minimum_too_low', `this root is already at epoch ${root.epoch}: ask the maintainers for the current numbers`);
    if (floor && older(minimum, floor)) fail('minimum_too_low', `this release accepts nothing older than ${floor.epoch}.${floor.version}`);
    const state: State = { stateVersion: 1, root: bytes.toString('utf8'), minimum, index: null, pins: [] };
    return { state, result: { root, minimum, rootExpiresSoon: remaining <= ROOT_EXPIRY_WARNING_MS } };
  }
  /** Only the embedded anchor brings a minimum: it was reviewed with the release. */
  #anchorOf(own?: ExternalRoot): { bytes: Buffer; floor?: Minimum } {
    if (!own) return this.#anchor ? { bytes: Buffer.from(this.#anchor.root), floor: this.#anchor.minimum } : fail('no_trusted_root', 'this release has no embedded root; pass one with its fingerprint');
    if (!KEY_ID.test(own.fingerprint) || rootFingerprint(own.root) !== own.fingerprint) fail('root_fingerprint_mismatch', `this root is ${rootFingerprint(own.root)}`);
    return { bytes: own.root };
  }

  /**
   * Brings the roots and the index up to date, or changes nothing about the
   * index. `acceptRemoved` lists the exact `name@version` that this user
   * verified and agrees to see gone in a new epoch.
   */
  async update(source: TrustSource, { acceptRemoved = [] }: { acceptRemoved?: readonly string[] } = {}) {
    for (const label of acceptRemoved) {
      const at = label.lastIndexOf('@');
      if (at < 1 || !this.#checks.validName(label.slice(0, at)) || !this.#checks.validVersion(label.slice(at + 1))) fail('invalid_removed_version', `${JSON.stringify(label)} is not name@version`);
    }
    return this.#store.exclusive(async () => {
      const state = await this.#store.load(); const now = this.#now();
      let root = openTrustedRoot(Buffer.from(state.root)); let steps = 0;
      for (let bytes; (bytes = await source.root(root.version + 1)); ) {
        if (++steps > MAX_ROOT_UPDATES) fail('too_many_root_updates');
        root = openNextRoot(bytes, root);
        state.root = bytes.toString('utf8');
        // Kept even if the index then fails: a removed key must stay removed.
        await this.#store.save(state);
      }
      if (timestamp(root.expires, 'root.expires') <= now) fail('root_expired', root.expires);

      const bytes = await source.index();
      const index = openIndex(bytes, root, this.#checks);
      if (index.epoch !== root.epoch) fail(index.epoch < root.epoch ? 'index_rollback' : 'index_epoch_mismatch', `epoch ${index.epoch}, the root says ${root.epoch}`);
      const previous = state.index === null ? undefined : reopenIndex(Buffer.from(state.index), this.#checks);
      for (const floor of previous ? [state.minimum, previous] : [state.minimum]) {
        if (older(index, floor)) fail('index_rollback', `got ${index.epoch}.${index.version}, already at ${floor.epoch}.${floor.version}`);
      }
      this.#assertFresh(index, now);
      if (previous && previous.epoch === index.epoch) {
        if (previous.version === index.version && indexDigest(previous) !== indexDigest(index)) fail('index_equivocation', `two different indexes are numbered ${index.version}`);
        assertIndexSuccessor(previous, index);
      }
      // Also across epochs: what this user already verified never changes.
      const removed = this.#removedPins(state.pins, previous, index);
      const pending = removed.filter(label => !acceptRemoved.includes(label));
      if (pending.length > 0) fail('verified_version_removed', `${pending.join(', ')}: verified on this computer and no longer listed. Ask the maintainers why by another channel; then repeat with --accept-removed for each one`);
      await this.#store.save({ ...state, index: bytes.toString('utf8') });
      return { root, index, rootsAccepted: steps, firstIndex: !previous, removed };
    });
  }
  #assertFresh(index: Index, now: number) {
    if (timestamp(index.expires, 'index.expires') <= now) fail('index_expired', index.expires);
    if (timestamp(index.issuedAt, 'index.issuedAt') > now + CLOCK_TOLERANCE_MS) fail('index_from_the_future', `issued ${index.issuedAt}; check the clock of this computer`);
  }
  /**
   * What this user verified and the new index drops. The pin stays, so the
   * same version can never come back with another content; and once the user
   * accepted an index without it, there is no reason to ask again.
   */
  #removedPins(pins: Pin[], previous: Index | undefined, next: Index): string[] {
    const find = (index: Index, name: string, version: string) => index.skills.find(item => item.name === name)?.versions.find(item => item.version === version);
    return pins.flatMap(({ name, versions }) => versions.filter(({ version, digest }) => {
      const entry = find(next, name, version);
      if (entry && entry.digest !== digest) fail('version_reused', `${name}@${version}`);
      return !entry && !(previous && !find(previous, name, version));
    }).map(({ version }) => `${name}@${version}`));
  }
  /** The accepted index, checked again: it may have expired or lost its key since. */
  #current(state: State): { root: Root; index: Index } {
    const root = openTrustedRoot(Buffer.from(state.root));
    if (state.index === null) return fail('no_index', 'run "skillshub trust update"');
    const now = this.#now();
    if (timestamp(root.expires, 'root.expires') <= now) fail('root_expired', root.expires);
    const index = openIndex(Buffer.from(state.index), root, this.#checks);
    if (index.epoch !== root.epoch) fail('index_rollback', 'the root started a new epoch; run "skillshub trust update"');
    this.#assertFresh(index, now);
    return { root, index };
  }

  async status() {
    const state = await this.#store.load();
    const root = openTrustedRoot(Buffer.from(state.root));
    const index = state.index === null ? undefined : reopenIndex(Buffer.from(state.index), this.#checks);
    return { root, index, minimum: state.minimum, pins: state.pins };
  }

  /** Verifies one bundle against the accepted index. Writes no file of the skill. */
  async verify(skill: string, source: TrustSource, options: VerifyOptions = {}) {
    return this.#store.exclusive(async () => {
      const state = await this.#store.load(); const { index } = this.#current(state);
      const at = skill.lastIndexOf('@');
      const name = at > 0 ? skill.slice(0, at) : skill; const wanted = at > 0 ? skill.slice(at + 1) : 'latest';
      if (!this.#checks.validName(name)) fail('invalid_skill_name');
      if (wanted !== 'latest' && !this.#checks.validVersion(wanted)) fail('invalid_skill_version');
      const listed = index.skills.find(item => item.name === name) ?? fail('skill_not_found', name);
      const entry = this.#select(listed, wanted, Boolean(options.allowYanked));
      let pin = state.pins.find(item => item.name === name); const firstUse = !pin;
      const keyId = this.#acceptedKey(listed, entry, pin, options.acceptAuthorKey);
      const known = pin?.versions.find(item => item.version === entry.version);
      if (known && known.digest !== entry.digest) fail('version_reused', `${name}@${entry.version}`);
      const { manifest, files } = openBundle(await source.bundle(entry.digest), name, entry, this.#checks.verifyManifest);

      const keyChanged = pin !== undefined && pin.keyId !== keyId;
      if (!pin) state.pins.push(pin = { name, keyId, versions: [] });
      pin.keyId = keyId;
      if (!known) pin.versions.push({ version: entry.version, digest: entry.digest });
      await this.#store.save(state);
      return { manifest, files, entry, firstUse, keyChanged, keyId };
    });
  }
  /** Same `latest` as the registry: the last usable version in publication order. */
  #select(skill: IndexSkill, wanted: string, allowYanked: boolean): IndexVersion {
    if (wanted === 'latest') return skill.versions.filter(item => item.status === 'active').at(-1) ?? fail('no_active_version', skill.name);
    const entry = skill.versions.find(item => item.version === wanted) ?? fail('version_not_found', `${skill.name}@${wanted}`);
    const label = `${skill.name}@${wanted} (${entry.reason})`;
    if (entry.status === 'revoked') fail('version_revoked', label);
    if (entry.status === 'yanked' && !allowYanked) fail('version_yanked', label);
    return entry;
  }
  /** The key to pin after this use, or an error if the change needs the user. */
  #acceptedKey(skill: IndexSkill, entry: IndexVersion, pin: Pin | undefined, accepted?: string): string {
    const position = (keyId: string) => skill.keys.findIndex(key => key.keyId === keyId);
    const signer = position(entry.keyId);
    if (!pin) return entry.keyId;
    const pinned = position(pin.keyId);
    // An older version, signed by an older key of the same history.
    if (pinned >= signer) return pin.keyId;
    const endorsed = pinned >= 0 && skill.keys.slice(pinned + 1, signer + 1).every(key => key.authorization.type === 'rotation');
    if (!endorsed && accepted !== entry.keyId) fail('author_key_changed', `${skill.name} was pinned to ${pin.keyId} and is now signed by ${entry.keyId}; confirm it with the author by another channel`);
    return entry.keyId;
  }
}
