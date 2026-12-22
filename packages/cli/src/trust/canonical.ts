import { createHash } from 'node:crypto';
import { fail } from './errors.js';

// Canonical JSON: the subset of RFC 8785 (JCS) that this protocol needs.
// Object keys are ordered by UTF-16 code units, never by locale: the result
// cannot depend on the system language or on the ICU data of the runtime.
// Numbers are safe integers only and strings are well-formed Unicode.

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

export function canonicalize(value: unknown, depth = 0): string {
  if (depth > 32) fail('non_canonical_json', 'nested too deeply');
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) fail('non_canonical_json', 'only safe integers are allowed');
    return String(value);
  }
  if (typeof value === 'string') {
    if (LONE_SURROGATE.test(value)) fail('non_canonical_json', 'malformed Unicode');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(item => canonicalize(item, depth + 1)).join(',')}]`;
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key => `${canonicalize(key)}:${canonicalize(object[key], depth + 1)}`).join(',')}}`;
  }
  return fail('non_canonical_json', `${typeof value} is not allowed`);
}

/**
 * Parses bytes that must already be canonical. Comparing them with their own
 * canonical form rejects duplicate keys, a BOM, extra spaces and invalid
 * UTF-8: two parsers can never read different things from the same signature.
 */
export function parseCanonical(bytes: Buffer, maxBytes: number): Json {
  if (bytes.length > maxBytes) fail('document_too_large', `more than ${maxBytes} bytes`);
  let value: Json;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { return fail('invalid_json'); }
  if (!Buffer.from(canonicalize(value)).equals(bytes)) fail('non_canonical_json');
  return value;
}

export function sha256Hex(data: Buffer | string) { return createHash('sha256').update(data).digest('hex'); }
