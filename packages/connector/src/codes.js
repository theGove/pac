/** Code issuance, lookup and rotation per (platform, deployment, course, student). Codes are encrypted at rest. */
import { deriveProfile, fromB64u, generateCode, toB64u, utf8, fromUtf8, randomBytes, concat } from '@pacport/core';

export async function importCodeKey(b64u) {
  const raw = fromB64u(b64u);
  if (raw.length !== 32) throw new Error('CODE_KEY must be 32 bytes, base64url');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptCode(key, code, lookupId) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(lookupId) }, key, utf8(code)));
  return toB64u(concat(iv, ct));
}

export async function decryptCode(key, enc, lookupId) {
  const b = fromB64u(enc);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12), additionalData: utf8(lookupId) }, key, b.subarray(12));
  return fromUtf8(new Uint8Array(pt));
}

/**
 * @param {import('./db.js').Db} db
 * @param {CryptoKey} key
 */
export function createCodes(db, key, today) {
  const find = db.prepare(`SELECT * FROM enrollments WHERE platform_id = ? AND deployment_id = ? AND context_id = ? AND subject = ?
    AND retired_on IS NULL`);
  const insert = db.prepare(`INSERT INTO enrollments (platform_id, deployment_id, context_id, subject, operator_id, code_enc, lookup_id, issued)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const byId = db.prepare('SELECT * FROM enrollments WHERE id = ?');

  async function issue(platformId, deploymentId, contextId, subject, operatorId) {
    const code = generateCode();
    const { lookupId } = await deriveProfile(code);
    const r = await insert.run(platformId, deploymentId, contextId, subject, operatorId, await encryptCode(key, code, lookupId), lookupId, today());
    return { enrollment: await byId.get(r.lastInsertRowid), code };
  }

  return {
    /** Finds or issues the code for this student in this course. A copied course is a new context, so it gets fresh codes. */
    async findOrIssue({ platformId, deploymentId, contextId, subject, operatorId }) {
      const e = await find.get(platformId, deploymentId, contextId, subject);
      if (e) return { enrollment: e, code: await decryptCode(key, e.code_enc, e.lookup_id) };
      return issue(platformId, deploymentId, contextId, subject, operatorId);
    },
    codeFor: (e) => decryptCode(key, e.code_enc, e.lookup_id),
    /** Rotation: a new code; the old lookup ID's events from today on are ignored. */
    async rotate(enrollmentId) {
      const old = await byId.get(enrollmentId);
      if (!old || old.retired_on) throw new Error('not_active');
      const fresh = await issue(old.platform_id, old.deployment_id, old.context_id, old.subject, old.operator_id);
      // issue() inserted the new row before retiring the old one; retire now.
      await db.prepare('UPDATE enrollments SET retired_on = ?, replaced_by = ? WHERE id = ?').run(today(), fresh.enrollment.id, old.id);
      return fresh;
    },
  };
}
