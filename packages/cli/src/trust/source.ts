import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { bundlePath } from './bundle.js';
import { fail } from './errors.js';
import { MAX_BUNDLE_BYTES, MAX_INDEX_BYTES, MAX_ROOT_BYTES } from './metadata.js';

/** Where documents come from. It is never trusted: it only returns bytes. */
export interface TrustSource {
  /** Undefined when that version does not exist. */
  root(version: number): Promise<Buffer | undefined>;
  index(): Promise<Buffer>;
  bundle(digest: string): Promise<Buffer>;
}

export async function readLimited(path: string, maxBytes: number): Promise<Buffer | undefined> {
  // Non-blocking, so that a pipe in place of a file cannot hang the client.
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (!file) return undefined;
  try {
    const info = await file.stat();
    if (!info.isFile()) fail('not_a_regular_file', JSON.stringify(path));
    if (info.size > maxBytes) fail('document_too_large', `more than ${maxBytes} bytes`);
    const buffer = Buffer.alloc(info.size + 1); let length = 0;
    for (;;) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) return buffer.subarray(0, length);
      length += bytesRead;
      if (length > info.size) fail('document_changed_while_reading');
    }
  } finally { await file.close(); }
}

/** A local copy of the registry repository. */
export function directorySource(directory: string): TrustSource {
  return {
    root: version => readLimited(join(directory, 'roots', `${version}.json`), MAX_ROOT_BYTES),
    index: async () => await readLimited(join(directory, 'index.json'), MAX_INDEX_BYTES) ?? fail('index_not_found'),
    bundle: async digest => await readLimited(join(directory, bundlePath(digest)), MAX_BUNDLE_BYTES) ?? fail('bundle_not_found', digest),
  };
}
