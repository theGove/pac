/** Node http <-> Web Request/Response, so handlers are plain fetch-style functions. */
import { createServer } from 'node:http';

export function serve(handler, port, host = '0.0.0.0') {
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const proto = req.headers['x-forwarded-proto'] ?? 'http';
      const url = `${proto}://${req.headers['x-forwarded-host'] ?? req.headers.host}${req.url}`;
      const request = new Request(url, {
        method: req.method,
        headers: /** @type {[string, string][]} */ (Object.entries(req.headers).filter(([, v]) => typeof v === 'string')),
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
      });
      Object.defineProperty(request, 'clientAddress', { value: req.socket.remoteAddress });
      const response = await handler(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(response.body ? Buffer.from(await response.arrayBuffer()) : undefined);
    } catch (e) {
      console.error('request failed:', e?.code ?? e?.message ?? 'error');
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('internal error');
    }
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}
