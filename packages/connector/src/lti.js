/**
 * LTI 1.3 on jose: OIDC login initiation, launch validation, Deep Linking responses and the
 * Assignment and Grade Services calls. Only launch, Deep Linking and AGS (line items, scores) are used.
 * Roster access (NRPS) is never requested.
 */
import { SignJWT, createLocalJWKSet, jwtVerify, importJWK } from 'jose';
import { randomBytes, toB64u } from '@pacport/core';

export const CLAIM = {
  messageType: 'https://purl.imsglobal.org/spec/lti/claim/message_type',
  version: 'https://purl.imsglobal.org/spec/lti/claim/version',
  deploymentId: 'https://purl.imsglobal.org/spec/lti/claim/deployment_id',
  targetLinkUri: 'https://purl.imsglobal.org/spec/lti/claim/target_link_uri',
  resourceLink: 'https://purl.imsglobal.org/spec/lti/claim/resource_link',
  roles: 'https://purl.imsglobal.org/spec/lti/claim/roles',
  context: 'https://purl.imsglobal.org/spec/lti/claim/context',
  custom: 'https://purl.imsglobal.org/spec/lti/claim/custom',
  ags: 'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint',
  dlSettings: 'https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings',
  dlContentItems: 'https://purl.imsglobal.org/spec/lti-dl/claim/content_items',
  dlData: 'https://purl.imsglobal.org/spec/lti-dl/claim/data',
};
export const SCOPES = {
  lineitem: 'https://purl.imsglobal.org/spec/lti-ags/scope/lineitem',
  score: 'https://purl.imsglobal.org/spec/lti-ags/scope/score',
};
const STAFF = [
  'http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor',
  'http://purl.imsglobal.org/vocab/lis/v2/membership#ContentDeveloper',
  'http://purl.imsglobal.org/vocab/lis/v2/membership/Instructor#TeachingAssistant',
  'http://purl.imsglobal.org/vocab/lis/v2/institution/person#Administrator',
  'http://purl.imsglobal.org/vocab/lis/v2/system/person#Administrator',
];
export const isStaff = (roles = []) => roles.some((r) => STAFF.includes(r));

const STATE_TTL = 10 * 60_000;

/**
 * @param {{ db: any, egress: typeof fetch, platforms: any[], publicUrl: string, toolKey: { privateJwk: any, publicJwk: any }, now?: () => number }} o
 */
export function createLti(o) {
  const now = o.now ?? Date.now;
  const db = o.db;
  const jwksCache = new Map();
  const tokenCache = new Map();
  let signingKey;
  const toolKey = async () => (signingKey ??= await importJWK(o.toolKey.privateJwk, 'RS256'));

  const platformFor = (iss, clientId) => o.platforms.find((p) => p.issuer === iss && (!clientId || p.client_id === clientId));

  async function jwks(platform, force = false) {
    const c = jwksCache.get(platform.id);
    if (c && !force && now() - c.at < 10 * 60_000) return c.set;
    const r = await o.egress(platform.jwks_url, { headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error('jwks_unavailable');
    const set = createLocalJWKSet(await r.json());
    jwksCache.set(platform.id, { at: now(), set });
    return set;
  }

  return {
    /** Step 1: the platform starts an OIDC login; we send the browser back to its auth endpoint. */
    async loginRedirect(params) {
      const platform = platformFor(params.iss, params.client_id);
      if (!platform) return { error: 'unknown_platform' };
      if (params.target_link_uri && !params.target_link_uri.startsWith(o.publicUrl)) return { error: 'bad_target' };
      const state = toB64u(randomBytes(24));
      const nonce = toB64u(randomBytes(24));
      await db.prepare('DELETE FROM lti_states WHERE created < ?').run(now() - STATE_TTL);
      await db.prepare('INSERT INTO lti_states (state, nonce, platform_id, created) VALUES (?, ?, ?, ?)').run(state, nonce, platform.id, now());
      const u = new URL(platform.auth_endpoint);
      const q = {
        scope: 'openid', response_type: 'id_token', response_mode: 'form_post', prompt: 'none',
        client_id: platform.client_id, redirect_uri: `${o.publicUrl}/lti/launch`, login_hint: params.login_hint,
        state, nonce, ...(params.lti_message_hint ? { lti_message_hint: params.lti_message_hint } : {}),
      };
      for (const [k, v] of Object.entries(q)) if (v !== undefined) u.searchParams.set(k, v);
      return { redirect: u.toString() };
    },

    /** Step 2: validate the id_token against the platform's JWKS, the state, nonce and deployment. */
    async validateLaunch(idToken, state) {
      const st = await db.prepare('SELECT * FROM lti_states WHERE state = ?').get(state ?? '');
      if (!st || now() - st.created > STATE_TTL) throw Object.assign(new Error('invalid_state'), { status: 401 });
      await db.prepare('DELETE FROM lti_states WHERE state = ?').run(state);
      const platform = o.platforms.find((p) => p.id === st.platform_id);
      const verify = async (force) => jwtVerify(idToken, await jwks(platform, force), {
        issuer: platform.issuer, audience: platform.client_id, algorithms: ['RS256'], clockTolerance: 60,
      });
      let payload;
      try {
        ({ payload } = await verify(false));
      } catch (e) {
        if (e.code !== 'ERR_JWKS_NO_MATCHING_KEY') throw Object.assign(new Error('invalid_token'), { status: 401 });
        ({ payload } = await verify(true));
      }
      if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== platform.client_id) throw Object.assign(new Error('invalid_azp'), { status: 401 });
      if (payload.nonce !== st.nonce) throw Object.assign(new Error('invalid_nonce'), { status: 401 });
      await db.prepare('DELETE FROM lti_nonces WHERE used < ?').run(now() - 24 * 3600_000);
      try { await db.prepare('INSERT INTO lti_nonces (nonce, used) VALUES (?, ?)').run(payload.nonce, now()); }
      catch { throw Object.assign(new Error('replayed_nonce'), { status: 401 }); }
      if (payload[CLAIM.version] !== '1.3.0') throw Object.assign(new Error('unsupported_version'), { status: 400 });
      const deploymentId = payload[CLAIM.deploymentId];
      if (!platform.deployment_ids.includes(deploymentId)) throw Object.assign(new Error('unknown_deployment'), { status: 403 });
      // Only the claims the conformance profile allows are read; names and emails are ignored.
      return {
        platform, deploymentId,
        messageType: payload[CLAIM.messageType],
        subject: payload.sub,
        roles: payload[CLAIM.roles] ?? [],
        contextId: payload[CLAIM.context]?.id,
        contextTitle: payload[CLAIM.context]?.title,
        resourceLink: payload[CLAIM.resourceLink],
        custom: payload[CLAIM.custom] ?? {},
        ags: payload[CLAIM.ags],
        deepLinking: payload[CLAIM.dlSettings],
      };
    },

    /** A signed LtiDeepLinkingResponse JWT. */
    async deepLinkResponse(platform, deploymentId, data, contentItems) {
      return new SignJWT({
        [CLAIM.messageType]: 'LtiDeepLinkingResponse', [CLAIM.version]: '1.3.0', [CLAIM.deploymentId]: deploymentId,
        [CLAIM.dlContentItems]: contentItems, ...(data ? { [CLAIM.dlData]: data } : {}), nonce: toB64u(randomBytes(16)),
      })
        .setProtectedHeader({ alg: 'RS256', kid: o.toolKey.publicJwk.kid, typ: 'JWT' })
        .setIssuer(platform.client_id).setAudience(platform.issuer).setIssuedAt().setExpirationTime('5m')
        .sign(await toolKey());
    },

    /** AGS access token by client-credentials grant with a signed JWT assertion. */
    async accessToken(platform, scopes) {
      const key = `${platform.id} ${scopes.join(' ')}`;
      const c = tokenCache.get(key);
      if (c && c.exp > now() + 30_000) return c.token;
      const assertion = await new SignJWT({ jti: toB64u(randomBytes(16)) })
        .setProtectedHeader({ alg: 'RS256', kid: o.toolKey.publicJwk.kid })
        .setIssuer(platform.client_id).setSubject(platform.client_id).setAudience(platform.token_audience ?? platform.token_endpoint)
        .setIssuedAt().setExpirationTime('5m').sign(await toolKey());
      const r = await o.egress(platform.token_endpoint, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
          client_assertion: assertion, scope: scopes.join(' '),
        }),
      });
      if (!r.ok) throw new Error(`token_failed_${r.status}`);
      const j = await r.json();
      tokenCache.set(key, { token: j.access_token, exp: now() + (j.expires_in ?? 3600) * 1000 });
      return j.access_token;
    },

    async postScore(platform, lineitemUrl, userId, scoreGiven, scoreMaximum) {
      const token = await this.accessToken(platform, [SCOPES.score]);
      const u = new URL(lineitemUrl);
      u.pathname = u.pathname.replace(/\/?$/, '/scores');
      const r = await o.egress(u.toString(), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/vnd.ims.lis.v1.score+json' },
        body: JSON.stringify({
          userId, scoreGiven, scoreMaximum, activityProgress: 'Completed', gradingProgress: 'FullyGraded', timestamp: new Date(now()).toISOString(),
        }),
      });
      if (!r.ok) throw new Error(`score_failed_${r.status}`);
    },
  };
}
