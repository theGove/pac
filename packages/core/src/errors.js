/**
 * Errors carry a code, never a value: a raw code or key must never reach a log or message.
 */
export class PacError extends Error {
  /** @param {string} code @param {string} [detail] a fixed description, never secret data */
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'PacError';
    this.code = code;
  }
}
