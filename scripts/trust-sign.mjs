#!/usr/bin/env node
// Offline signing for the trust protocol (docs/architecture/trust-protocol.md).
// Run it on the machine that holds the key, never in CI. It uses no network.
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { canonicalize } from '../packages/cli/dist/trust/canonical.js';
import { describeKey, signPayload } from '../packages/cli/dist/trust/keys.js';
import { assertIndexSuccessor, assertNewEpoch, authorRotationPayload, checkRoot, openIndex, openNextRoot, openTrustedRoot } from '../packages/cli/dist/trust/metadata.js';
import { fail } from '../packages/cli/dist/trust/errors.js';
import { rootFingerprint } from '../packages/cli/dist/trust/client.js';
import { validSkillName, validVersion } from '../packages/control-plane/dist/server.js';

const USAGE = `Usage (keys are PEM files; an encrypted one asks for its passphrase):
  trust-sign.mjs public  --key key.pem
  trust-sign.mjs root    --key root.pem  --in root-2.json --out roots/2.json [--previous roots/1.json]
  trust-sign.mjs index   --key index.pem --in next.json --out index.json --root roots/2.json (--previous index.json | --first)
      after changing the index key or the epoch, add the root that authorized --previous, then the ones between it and --root:
      --previous-root roots/1.json [--previous-root ...] --previous-fingerprint <sha256 of the first one>
      [--accept-removed name@version]  drop a published version, only in a new epoch
  trust-sign.mjs rotate-author --key old.pem --name my-skill --new-key new-public.pem
"--in" is the unsigned document, or one that still needs another signature.`;
const rules = { validName: validSkillName, validVersion };

function passphrase() {
  if (!process.stdin.isTTY) throw new Error('this key is encrypted: run the command in a terminal');
  process.stderr.write('Passphrase: '); process.stdin.setRawMode(true); process.stdin.resume();
  return new Promise((resolve, reject) => {
    let text = '';
    process.stdin.on('data', function read(chunk) {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003' || char === '\r' || char === '\n') {
          process.stdin.off('data', read); process.stdin.setRawMode(false); process.stdin.pause(); process.stderr.write('\n');
          return char === '\u0003' ? reject(new Error('cancelled')) : resolve(text);
        }
        text = char === '\u007f' ? text.slice(0, -1) : text + char;
      }
    });
  });
}
async function privateKey(path) {
  const pem = readFileSync(path, 'utf8');
  return pem.includes('ENCRYPTED') ? createPrivateKey({ key: pem, passphrase: await passphrase() }) : createPrivateKey(pem);
}
function addSignature(domain, input, key) {
  const signed = input.signed ?? input;
  const signature = signPayload(domain, signed, key);
  const signatures = [...(input.signatures ?? []).filter(item => item.keyId !== signature.keyId), signature].sort((a, b) => a.keyId < b.keyId ? -1 : 1);
  return { signed, signatures };
}
/**
 * The previous index, verified as a client did at the time. Its root comes
 * from the same place as the index, so it needs a fingerprint kept apart;
 * from there on, each root must be signed by the one before, up to --root.
 */
function openPrevious(bytes, rootBytes, chain, fingerprint) {
  let authorizing = openTrustedRoot(rootBytes);
  if (chain.length > 0) {
    if (!fingerprint) fail('previous_fingerprint_required', 'pass --previous-fingerprint with the fingerprint of the first --previous-root, from your own records');
    if (rootFingerprint(chain[0]) !== fingerprint) fail('root_fingerprint_mismatch', `the first --previous-root is ${rootFingerprint(chain[0])}`);
    authorizing = openTrustedRoot(chain[0]);
    [...chain.slice(1), rootBytes].reduce((trusted, next) => openNextRoot(next, trusted), authorizing);
  }
  const hint = chain.length > 0 ? '' : ' (if the index key or the epoch changed, pass --previous-root)';
  let previous;
  try { previous = openIndex(bytes, authorizing, rules); }
  catch (error) { if (['unknown_index_key', 'invalid_index_signature'].includes(error.code)) error.message = `${error.code}: --previous is not signed as root ${authorizing.version} requires${hint}`; throw error; }
  if (previous.epoch !== authorizing.epoch) fail('index_epoch_mismatch', `--previous has epoch ${previous.epoch} and root ${authorizing.version} has ${authorizing.epoch}${hint}`);
  return previous;
}
async function main() {
  const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: Object.fromEntries([
    ...['key', 'in', 'out', 'previous', 'root', 'name', 'new-key', 'previous-fingerprint'].map(name => [name, { type: 'string' }]),
    ...['previous-root', 'accept-removed'].map(name => [name, { type: 'string', multiple: true, default: [] }]), ['first', { type: 'boolean' }]]) });
  const need = (...names) => { for (const name of names) if (!values[name]) throw new Error(`--${name} is required\n${USAGE}`); };
  if (!['public', 'root', 'index', 'rotate-author'].includes(command)) throw new Error(USAGE);
  need('key');
  if (command === 'public') return console.log(JSON.stringify(describeKey(createPublicKey(await privateKey(values.key))), null, 2));
  if (command === 'rotate-author') {
    need('name', 'new-key');
    if (!validSkillName(values.name)) throw new Error('invalid_skill_name');
    const key = await privateKey(values.key); const next = describeKey(createPublicKey(readFileSync(values['new-key'])));
    const { keyId, signature } = signPayload('authorRotation', authorRotationPayload(values.name, describeKey(createPublicKey(key)).keyId, next.keyId), key);
    return console.log(JSON.stringify({ previousKeyId: keyId, entry: { ...next, authorization: { type: 'rotation', signature } } }, null, 2));
  }
  need('in', 'out');
  // Read everything that is compared before writing: --out may be --previous.
  const input = JSON.parse(readFileSync(values.in, 'utf8'));
  const previous = values.previous && readFileSync(values.previous);
  if (command === 'root') {
    checkRoot(input.signed ?? input);
    const envelope = addSignature('root', input, await privateKey(values.key)); const bytes = Buffer.from(canonicalize(envelope));
    // Outside the try: only the new root may still lack signatures.
    const trusted = previous && openTrustedRoot(previous);
    let missing;
    try { trusted ? openNextRoot(bytes, trusted) : openTrustedRoot(bytes); }
    catch (error) { if (!['invalid_root_signature', 'unknown_root_key'].includes(error.code)) throw error; missing = error.message; }
    if (!previous && envelope.signed.version !== 1) throw new Error('--previous is required after the first root');
    if (!missing && existsSync(values.out)) throw new Error(`${values.out} exists: a root is never replaced`);
    writeFileSync(values.out, bytes);
    return console.log(missing ? `Still incomplete, do not publish (${missing})` : `Root ${envelope.signed.version} complete. Fingerprint: ${rootFingerprint(bytes)}`);
  }
  need('root');
  if (Boolean(previous) === Boolean(values.first)) throw new Error('pass --previous with the index published now, or --first if there is none');
  if (values.first && values['previous-root'].length > 0) throw new Error('--previous-root only goes with --previous');
  const rootBytes = readFileSync(values.root); const root = openTrustedRoot(rootBytes);
  const before = previous && openPrevious(previous, rootBytes, values['previous-root'].map(path => readFileSync(path)), values['previous-fingerprint']);
  const envelope = addSignature('index', input, await privateKey(values.key)); const bytes = Buffer.from(canonicalize(envelope));
  const index = openIndex(bytes, root, rules);
  if (index.epoch !== root.epoch) throw new Error(`index epoch must be ${root.epoch}`);
  if (before) {
    if (index.epoch === before.epoch) {
      if (index.version <= before.version) throw new Error(`index version must be larger than ${before.version}`);
      assertIndexSuccessor(before, index);
    } else if (index.epoch < before.epoch) throw new Error('index epoch cannot go back');
    else assertNewEpoch(before, index, values['accept-removed']);
  }
  writeFileSync(values.out, bytes);
  console.log(`Index ${index.epoch}.${index.version} signed, expires ${index.expires}`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
