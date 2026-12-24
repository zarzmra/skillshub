/** Every rejection has a stable code; messages only carry validated or quoted values. */
export class TrustError extends Error {
  constructor(readonly code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'TrustError';
  }
}
export function fail(code: string, detail?: string): never { throw new TrustError(code, detail); }
