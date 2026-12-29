import { defineConfig } from 'vite';
import { readdir, copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { visionProxyOptions, visionRequestGuard } from './scripts/vision-proxy.js';

// Serve/copy the installed Blockly media unchanged. No CDN or node_modules edits.
const mediaDirectory = fileURLToPath(new URL('./node_modules/blockly/media/', import.meta.url));

export default defineConfig({
  base: './',
  server: { proxy: { '/api/': visionProxyOptions() } },
  preview: { proxy: { '/api/': visionProxyOptions() } },
  plugins: [{
    name: 'local-blockly-media',
    configureServer(server) {
      server.middlewares.use(visionRequestGuard);
      server.middlewares.use('/blockly-media', (req, res, next) => {
        const name = (req.url || '').split('?')[0].replace(/^\//, '');
        if (!/^[\w.-]+$/.test(name)) return next();
        const type = { '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.mp3': 'audio/mpeg', '.cur': 'image/x-icon' };
        import('node:fs').then(({ createReadStream }) => {
          const stream = createReadStream(path.join(mediaDirectory, name));
          stream.on('error', () => { if (!res.headersSent) { res.statusCode = 404; res.end(); } });
          res.setHeader('Content-Type', type[path.extname(name)] || 'application/octet-stream');
          stream.pipe(res);
        }).catch(next);
      });
    },
    configurePreviewServer(server) { server.middlewares.use(visionRequestGuard); },
    async writeBundle(options) {
      const target = path.join(options.dir, 'blockly-media');
      await mkdir(target, { recursive: true });
      await Promise.all((await readdir(mediaDirectory)).map((name) => copyFile(path.join(mediaDirectory, name), path.join(target, name))));
    },
  }],
  build: {
    rollupOptions: {
      output: { manualChunks: (id) => id.replaceAll('\\', '/').includes('/node_modules/blockly/') ? 'blockly' : undefined },
    },
    chunkSizeWarningLimit: 1600,
  },
});