// What the control plane needs from its storage. Every method is
// asynchronous so that a database can implement it; the rules in these
// comments are checked by tests/contracts/repositories.mjs, which every
// implementation must pass.

export type SkillStatus = 'pending' | 'approved' | 'rejected';
export type SkillFile = { readonly path: string; readonly integrity: string; readonly size: number };
export type Skill = {
  readonly manifestVersion?: number; readonly name: string; readonly version: string; readonly description?: string;
  readonly license?: string; readonly entry?: string; readonly files?: readonly SkillFile[];
  readonly forkedFrom?: { readonly name: string; readonly version: string; readonly integrity?: string };
  readonly dependencies?: readonly string[]; readonly repository?: string; readonly integrity?: string;
  readonly signature?: string; readonly publicKey?: string;
  readonly status: SkillStatus; readonly score: number; readonly changelog?: readonly string[];
};
export type ContentFile = { readonly path: string; readonly contentBase64: string };
/** Never carries API key hashes: callers have no use for them. */
export type Workspace = { readonly id: string; readonly name: string; readonly active: boolean };

export type PublishRequest = { workspaceId: string; skill: Skill; content?: readonly ContentFile[] };
/**
 * - `created`: the version, its content and, for a new name, its owner were
 *   stored together.
 * - `name_taken`: the name belongs to another workspace.
 * - `version_exists`: that version was already published.
 *
 * Only `created` changes anything.
 */
export type PublishResult = 'created' | 'name_taken' | 'version_exists';

/**
 * Published skills. Input is already validated. A manifest must come back
 * exactly as it was stored, key order included: signatures cover its bytes.
 */
export interface SkillRepository {
  /**
   * One version. Without `version`, or with 'latest': the last approved
   * version in publication order or, if none is approved, the last one.
   */
  find(name: string, version?: string): Promise<Skill | undefined>;
  /** For every name, the version that `find(name)` returns. */
  listLatest(): Promise<readonly Skill[]>;
  /** Files of one exact version, whatever its status: the caller decides who may read them. */
  content(name: string, version: string): Promise<readonly ContentFile[] | undefined>;
  /**
   * Atomic. The first workspace that publishes a name owns it, and a
   * published version never changes, also when two requests arrive at once.
   */
  publish(request: PublishRequest): Promise<PublishResult>;
}

export interface WorkspaceRepository {
  find(id: string): Promise<Workspace | undefined>;
  /**
   * The workspace that holds the API key with this SHA-256 (hex), if any.
   * Inactive ones are returned too: the caller must check `active` before it
   * authorizes anything.
   */
  findByApiKeyHash(hash: string): Promise<Workspace | undefined>;
}
