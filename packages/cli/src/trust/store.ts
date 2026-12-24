import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalize, parseCanonical } from './canonical.js';
import { fail } from './errors.js';
import { readLimited } from './source.js';

// What the client remembers. Losing it silently would allow a rollback, so a
// marker next to it tells "never used" from "lost", and neither case is ever
// resolved without an explicit order from the user.

export type Pin = { name: string; keyId: string; versions: Array<{ version: string; digest: string }> };
export type State = {
  stateVersion: 1;
  /** Exact text of the root trusted now. */
  root: string;
  /** Never accept an index older than this, even before the first one. */
  minimum: { epoch: number; version: number };
  /** Exact text of the last index accepted. */
  index: string | null;
  pins: Pin[];
};
const MAX_STATE_BYTES = 64 * 1024 * 1024;

export class StateStore {
  constructor(readonly directory: string) {}
  get #state() { return join(this.directory, 'state.json'); }
  get #marker() { return join(this.directory, 'initialized'); }

  async condition(): Promise<'uninitialized' | 'lost' | 'corrupt' | 'ready'> {
    const bytes = await readLimited(this.#state, MAX_STATE_BYTES);
    if (!bytes) return await stat(this.#marker).then(() => 'lost' as const, () => 'uninitialized' as const);
    try { decode(bytes); return 'ready'; } catch { return 'corrupt'; }
  }
  async load(): Promise<State> {
    const condition = await this.condition();
    if (condition === 'uninitialized') fail('trust_state_uninitialized', 'run "skillshub trust init"');
    if (condition !== 'ready') fail(`trust_state_${condition}`, 'the last accepted index is unknown; see "skillshub trust recover --help"');
    return decode((await readLimited(this.#state, MAX_STATE_BYTES))!);
  }
  /** Whole or not at all, also if the machine stops in the middle. */
  async save(state: State) { await this.#mark(); await this.#write(this.#state, canonicalize(state)); }
  /**
   * The first save. The marker goes last: alone, it would mean that a state
   * was lost, and if this fails the computer was never initialized.
   */
  async create(state: State) {
    await this.#write(this.#state, canonicalize(state));
    try { await this.#mark(); } catch (error) { await rm(this.#state, { force: true }); throw error; }
  }
  async #mark() { await this.#write(this.#marker, 'SkillsHub trust state was created here. Do not delete: see docs/architecture/trust-protocol.md\n'); }
  async #write(path: string, text: string) {
    const temporary = `${path}.${randomUUID()}`;
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(text); await file.sync(); } finally { await file.close(); }
      await rename(temporary, path);
    } catch (error) { await rm(temporary, { force: true }); throw error; }
    // The rename itself; directories cannot be opened on Windows.
    await open(this.directory, 'r').then(async directory => { try { await directory.sync(); } finally { await directory.close(); } }).catch(() => undefined);
  }
  /** Keeps what is left of a damaged state, for diagnosis. */
  async setAside() {
    const kept = `${this.#state}.damaged-${randomUUID()}`;
    return rename(this.#state, kept).then(() => kept, () => undefined);
  }
  /** One process at a time: a slow one must not write an older index over a newer one. */
  async exclusive<T>(run: () => Promise<T>): Promise<T> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, 'lock');
    const lock = await open(path, 'wx', 0o600).catch(async error => {
      if (error.code !== 'EEXIST') throw error;
      return fail('trust_state_busy', `process ${JSON.stringify((await readFile(path, 'utf8').catch(() => '')).slice(0, 20))} holds ${path}; delete that file only if the process no longer exists`);
    });
    try { await lock.writeFile(String(process.pid)); return await run(); }
    finally { await lock.close(); await rm(path, { force: true }); }
  }
}
function decode(bytes: Buffer): State {
  const state = parseCanonical(bytes, MAX_STATE_BYTES) as any;
  const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 1;
  if (state?.stateVersion !== 1 || typeof state.root !== 'string' || !(state.index === null || typeof state.index === 'string')
    || !count(state.minimum?.epoch) || !count(state.minimum?.version) || !Array.isArray(state.pins)
    || !state.pins.every((pin: any) => typeof pin?.name === 'string' && typeof pin.keyId === 'string' && Array.isArray(pin.versions)
      && pin.versions.every((item: any) => typeof item?.version === 'string' && typeof item.digest === 'string'))) fail('trust_state_corrupt');
  return state as State;
}
