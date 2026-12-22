import { timingSafeEqual } from 'node:crypto';
import type { ContentFile, PublishRequest, PublishResult, Skill, SkillRepository, Workspace, WorkspaceRepository } from './types.js';

// The state lives in this process and is lost when it stops. Each method
// does its reads and writes without awaiting in between, which is what makes
// publish() atomic here.

/** A frozen copy: neither the caller's object nor a returned one can change the state. */
function snapshot<T>(value: T): T {
  if (Array.isArray(value)) return Object.freeze(value.map(snapshot)) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item)]))) as T;
}

export class InMemorySkillRepository implements SkillRepository {
  // Keyed by name + version, in publication order.
  readonly #skills = new Map<string, Skill>();
  readonly #content = new Map<string, readonly ContentFile[]>();
  readonly #owners = new Map<string, string>();

  /** Initial skills have no owner: the first workspace that publishes the name gets it. */
  constructor(initial: ReadonlyArray<{ skill: Skill; content?: readonly ContentFile[] }> = []) {
    for (const { skill, content } of initial) this.#store(skill, content);
  }

  async find(name: string, version?: string) {
    if (version && version !== 'latest') return this.#skills.get(key(name, version));
    const versions = [...this.#skills.values()].filter(skill => skill.name === name);
    return versions.filter(skill => skill.status === 'approved').at(-1) ?? versions.at(-1);
  }
  async listLatest() {
    const latest = new Map<string, Skill>();
    for (const skill of this.#skills.values()) {
      if (skill.status === 'approved' || latest.get(skill.name)?.status !== 'approved') latest.set(skill.name, skill);
    }
    return [...latest.values()];
  }
  async content(name: string, version: string) {
    return this.#content.get(key(name, version));
  }
  async publish({ workspaceId, skill, content }: PublishRequest): Promise<PublishResult> {
    const owner = this.#owners.get(skill.name);
    if (owner !== undefined && owner !== workspaceId) return 'name_taken';
    if (this.#skills.has(key(skill.name, skill.version))) return 'version_exists';
    this.#store(skill, content);
    this.#owners.set(skill.name, workspaceId);
    return 'created';
  }
  #store(skill: Skill, content?: readonly ContentFile[]) {
    this.#skills.set(key(skill.name, skill.version), snapshot(skill));
    if (content) this.#content.set(key(skill.name, skill.version), snapshot(content));
  }
}
function key(name: string, version: string) { return `${name}\0${version}`; }

export class InMemoryWorkspaceRepository implements WorkspaceRepository {
  readonly #workspaces = new Map<string, Workspace>();
  readonly #keys: Array<{ hash: Buffer; workspaceId: string }> = [];

  constructor(initial: ReadonlyArray<Workspace & { apiKeyHashes: readonly string[] }> = []) {
    for (const { id, name, active, apiKeyHashes } of initial) {
      this.#workspaces.set(id, Object.freeze({ id, name, active }));
      for (const hash of apiKeyHashes) this.#keys.push({ hash: Buffer.from(hash, 'hex'), workspaceId: id });
    }
  }

  async find(id: string) { return this.#workspaces.get(id); }
  async findByApiKeyHash(hash: string) {
    const presented = Buffer.from(hash, 'hex');
    const match = this.#keys.find(stored => stored.hash.length === presented.length && timingSafeEqual(stored.hash, presented));
    return match && this.#workspaces.get(match.workspaceId);
  }
}
