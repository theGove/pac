/**
 * The only way connector code reaches the network. Any host not on the allowlist is refused, so the
 * "no uploads outside the university" property is enforced in code as well as by network policy.
 */
export class EgressDenied extends Error {
  constructor(host) { super(`egress_denied: ${host}`); this.code = 'egress_denied'; }
}

/** @param {Iterable<string>} hosts @param {typeof fetch} [baseFetch] */
export function createEgress(hosts, baseFetch = fetch) {
  const allowed = new Set([...hosts].map((h) => h.toLowerCase()));
  const egress = async (url, init) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && egress.allowHttp)) throw new EgressDenied(u.host);
    if (!allowed.has(u.host.toLowerCase())) throw new EgressDenied(u.host);
    return baseFetch(u, { redirect: 'error', ...init });
  };
  egress.allow = (host) => allowed.add(host.toLowerCase());
  egress.hosts = () => [...allowed].sort();
  egress.allowHttp = false;
  return egress;
}

export const hostOf = (url) => new URL(url).host;
