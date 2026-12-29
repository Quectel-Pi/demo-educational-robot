export const visionTarget = 'http://127.0.0.1:8765';

export function isLocalVisionRequest(request) {
  const { host, origin } = request.headers;
  const port = request.socket.localPort;
  return [`127.0.0.1:${port}`, `localhost:${port}`].includes(host)
    && (origin === undefined || origin === `http://${host}`);
}

export function visionRequestGuard(request, response, next) {
  if (!request.url?.startsWith('/api/')) return next();
  if (isLocalVisionRequest(request)) return next();
  response.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ error: 'Local same-origin vision requests only' }));
}

export function visionProxyOptions() {
  return {
    target: visionTarget, changeOrigin: true,
    configure(proxy) {
      proxy.on('proxyReq', (outgoing, incoming) => {
        // The guard runs before the proxy. Rewrite only a previously validated
        // same-origin Origin; never turn an arbitrary external Origin into local.
        if (incoming.headers.origin !== undefined) outgoing.setHeader('Origin', visionTarget);
      });
    },
  };
}