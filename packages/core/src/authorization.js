/**
 * Vendor authorizations (spec: Authorization and return handle): a compact JWS signed with EdDSA
 * (Ed25519) by the operator's registered authorization key, `kid` naming that key. Claims: iss
 * (operator ID), aud (vendor ID), assessment_id, assess_pub, handle, jti, iat, exp, and `package` (the
 * scoring package ID) when a scorer scores the assessment; lifetime at most 4 hours; no lookup ID, seat
 * token, course or university data.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { canonicalJson } from './canonical-json.js';
import { fromB64u, fromUtf8, randomBytes, toB64u, utf8 } from './encoding.js';
import { PacError } from './errors.js';

export const MAX_AUTHORIZATION_SECONDS = 4 * 3600;
const CLAIMS = ['iss', 'aud', 'assessment_id', 'assess_pub', 'handle', 'jti', 'iat', 'exp'];
const OPTIONAL = ['package'];
const PACKAGE = /^[0-9a-f]{64}$/;

export const newHandle = () => toB64u(randomBytes(16));

/** @param {object} claims @param {Uint8Array} secret @param {string} kid */
export function signAuthorization(claims, secret, kid) {
  for (const c of CLAIMS) if (claims[c] === undefined) throw new PacError('invalid_authorization', `missing ${c}`);
  for (const k of Object.keys(claims)) if (!CLAIMS.includes(k) && !OPTIONAL.includes(k)) throw new PacError('invalid_authorization', 'extra claim');
  if (claims.package !== undefined && !PACKAGE.test(claims.package)) throw new PacError('invalid_authorization', 'package');
  if (claims.exp - claims.iat > MAX_AUTHORIZATION_SECONDS) throw new PacError('invalid_authorization', 'lifetime');
  const head = toB64u(utf8(canonicalJson({ alg: 'EdDSA', kid, typ: 'pac-authz+jwt' })));
  const body = toB64u(utf8(canonicalJson(claims)));
  return `${head}.${body}.${toB64u(ed25519.sign(utf8(`${head}.${body}`), secret))}`;
}

/** Splits without trusting anything. @returns {{ header: any, claims: any, signingInput: Uint8Array, signature: Uint8Array }} */
export function decodeAuthorization(jws) {
  const parts = typeof jws === 'string' ? jws.split('.') : [];
  if (parts.length !== 3) throw new PacError('invalid_authorization');
  try {
    return {
      header: JSON.parse(fromUtf8(fromB64u(parts[0]))),
      claims: JSON.parse(fromUtf8(fromB64u(parts[1]))),
      signingInput: utf8(`${parts[0]}.${parts[1]}`),
      signature: fromB64u(parts[2]),
    };
  } catch {
    throw new PacError('invalid_authorization');
  }
}

/**
 * Verifies signature and claims. The caller supplies the key for header.kid (from the registry) and
 * the replay check.
 * @param {string} jws
 * @param {{ keyFor: (kid: string) => { public_key: string, operator_id: string } | undefined, audience: string,
 *   now?: number, seen?: (jti: string) => boolean }} o
 */
export function verifyAuthorization(jws, o) {
  const { header, claims, signingInput, signature } = decodeAuthorization(jws);
  if (header.alg !== 'EdDSA' || typeof header.kid !== 'string') throw new PacError('invalid_authorization', 'header');
  const entry = o.keyFor(header.kid);
  if (!entry) throw new PacError('unknown_key', 'operator');
  let ok = false;
  try { ok = ed25519.verify(signature, signingInput, fromB64u(entry.public_key)); } catch { ok = false; }
  if (!ok) throw new PacError('bad_signature', 'authorization');
  for (const c of CLAIMS) if (claims[c] === undefined) throw new PacError('invalid_authorization', `missing ${c}`);
  if (claims.package !== undefined && !PACKAGE.test(claims.package)) throw new PacError('invalid_authorization', 'package');
  if (claims.iss !== entry.operator_id) throw new PacError('invalid_authorization', 'iss');
  if (claims.aud !== o.audience) throw new PacError('invalid_authorization', 'aud');
  const now = o.now ?? Math.floor(Date.now() / 1000);
  if (claims.exp <= now) throw new PacError('invalid_authorization', 'expired');
  if (claims.iat > now + 120) throw new PacError('invalid_authorization', 'iat');
  if (claims.exp - claims.iat > MAX_AUTHORIZATION_SECONDS) throw new PacError('invalid_authorization', 'lifetime');
  if (o.seen?.(claims.jti)) throw new PacError('invalid_authorization', 'replayed');
  return claims;
}
