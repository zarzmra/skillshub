import { Command } from 'commander';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { rootFingerprint, TrustChecks, TrustClient } from './client.js';
import { fail } from './errors.js';
import { MAX_ROOT_BYTES } from './metadata.js';
import { directorySource, readLimited } from './source.js';

function stateDirectory(chosen?: string) {
  if (chosen) return resolve(chosen);
  const home = homedir();
  return isAbsolute(home) ? join(home, '.skillshub', 'trust') : fail('home_directory_not_found', 'pass --state');
}
function positive(value: string) { return /^[1-9]\d{0,15}$/.test(value) ? Number(value) : fail('invalid_minimum', JSON.stringify(value)); }
/** Both numbers or neither; the client decides whether they are required. */
function minimumOf({ minimumEpoch, minimumVersion }: { minimumEpoch?: string; minimumVersion?: string }) {
  if (minimumEpoch === undefined && minimumVersion === undefined) return undefined;
  if (minimumEpoch === undefined || minimumVersion === undefined) return fail('minimum_required', 'pass --minimum-epoch and --minimum-version together, both obtained from another channel');
  return { epoch: positive(minimumEpoch), version: positive(minimumVersion) };
}
function warnExpiry(expires: string) { console.log(`Warning: this root expires on ${expires}. Without a newer one, every command will stop then: ask the maintainers for it.`); }
async function ownRoot(options: { root?: string; fingerprint?: string }) {
  if (!options.root && !options.fingerprint) return undefined;
  if (!options.root || !options.fingerprint) return fail('root_and_fingerprint_required', 'pass both; the fingerprint must come from another channel than the file');
  return { root: await readLimited(resolve(options.root), MAX_ROOT_BYTES) ?? fail('root_not_found'), fingerprint: options.fingerprint };
}

/** `checks` are the validations that `install` already uses. */
export function registerTrustCommands(program: Command, checks: TrustChecks) {
  const trust = program.command('trust').description('Verify a signed static index and its bundles (installs nothing)');
  const command = (name: string) => trust.command(name).option('--state <path>', 'directory of the local trust state', undefined);
  const client = (options: { state?: string }) => new TrustClient({ directory: stateDirectory(options.state), checks });

  command('init').description('Anchor a root on first use')
    .option('--root <file>', 'root document, if this release has none')
    .option('--fingerprint <sha256>', 'its fingerprint, obtained from another channel')
    .option('--minimum-epoch <n>', 'epoch of the last index announced by the maintainers (required with --root)')
    .option('--minimum-version <n>', 'its version, obtained from another channel (required with --root)')
    .action(async options => {
      const { root, minimum, rootExpiresSoon } = await client(options).initialize(await ownRoot(options), minimumOf(options));
      console.log(`Root ${root.version} anchored. Oldest index accepted: ${minimum.epoch}.${minimum.version}`);
      if (rootExpiresSoon) warnExpiry(root.expires);
    });
  command('update').description('Accept newer roots and a newer index').requiredOption('--from <directory>', 'copy of the registry repository')
    .option('--accept-removed <name@version>', 'accept that a new epoch no longer lists this verified version (can be repeated)', (value: string, all: string[]) => [...all, value], [])
    .action(async options => {
      const { root, index, rootsAccepted, firstIndex, removed } = await client(options).update(directorySource(resolve(options.from)), { acceptRemoved: options.acceptRemoved });
      console.log(`Index ${index.epoch}.${index.version} accepted: ${index.skills.length} skills, expires ${index.expires} (root ${root.version}${rootsAccepted ? `, ${rootsAccepted} new` : ''})`);
      if (removed.length > 0) console.log(`Warning: no longer listed: ${removed.join(', ')}. What you already have is not deleted.`);
      if (firstIndex) console.log('This is the first index on this computer: compare its number with the one the maintainers publish.');
    });
  command('verify <skill>').description('Verify a bundle: name or name@version').requiredOption('--from <directory>', 'copy of the registry repository')
    .option('--allow-yanked', 'accept a withdrawn version (never a revoked one)')
    .option('--accept-author-key <sha256>', 'accept this exact new author key')
    .action(async (skill, options) => {
      const result = await client(options).verify(skill, directorySource(resolve(options.from)), { allowYanked: options.allowYanked, acceptAuthorKey: options.acceptAuthorKey });
      console.log(`Verified ${result.manifest.name}@${result.manifest.version} (${result.files.length} files): index signature, author signature and hashes`);
      console.log(`Author key: ${result.keyId}${result.firstUse ? ' (first use, now pinned)' : result.keyChanged ? ' (changed, now pinned)' : ''}`);
      if (result.entry.status === 'yanked') console.log(`Warning: this version was withdrawn (${result.entry.reason})`);
      console.log('Signed does not mean safe: read the skill before using it.');
    });
  command('status').description('Show what this computer trusts').action(async options => {
    const { root, index, minimum, pins } = await client(options).status();
    console.log(`Root ${root.version}, expires ${root.expires}`);
    console.log(index ? `Index ${index.epoch}.${index.version}, expires ${index.expires}` : `No index yet. Oldest accepted: ${minimum.epoch}.${minimum.version}`);
    for (const pin of pins) console.log(`${pin.name}  ${pin.keyId}`);
  });
  command('recover').description('Start again after losing the local state')
    .requiredOption('--minimum-epoch <n>', 'epoch of the last index published by the maintainers')
    .requiredOption('--minimum-version <n>', 'its version, obtained from another channel')
    .option('--root <file>', 'root document, if this release has none').option('--fingerprint <sha256>', 'its fingerprint, obtained from another channel')
    .action(async options => {
      const { root, minimum, rootExpiresSoon, kept } = await client(options).recover(minimumOf(options)!, await ownRoot(options));
      console.log(`Trust state recovered. Oldest index accepted: ${minimum.epoch}.${minimum.version}`);
      if (rootExpiresSoon) warnExpiry(root.expires);
      if (kept) console.log(`Damaged state kept in ${kept}`);
      console.log('Pinned author keys were lost: compare each key again with its author.');
    });
  trust.command('fingerprint <file>').description('Print the fingerprint of a root document').action(async file => {
    console.log(rootFingerprint(await readLimited(resolve(file), MAX_ROOT_BYTES) ?? fail('root_not_found')));
  });
}
