import { defineConfig } from 'vite';
import { isBuiltin } from 'node:module';
import { relative, resolve } from 'node:path';

const serverPackages = /^(?:ajv|exceljs|fastify|pg|@fastify\/[^/]+|@modelcontextprotocol\/sdk)(?:\/|$)/;
const offlineContracts = resolve('web/offline/contracts.ts');

export default defineConfig({
  plugins: [{
    name: 'browser-contracts',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer && source.endsWith('/contracts.ts') && !importer.replaceAll('\\', '/').endsWith('/offline/contracts.ts')) {
        return offlineContracts;
      }
    },
  }, {
    name: 'browser-runtime-boundary',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source.startsWith('ajv/dist/runtime/') && importer?.replaceAll('\\', '/').endsWith('/offline/generated/validators.js')) return;
      if (importer && (isBuiltin(source) || serverPackages.test(source))) {
        this.error(`Browser runtime cannot load ${source} (imported by ${relative(process.cwd(), importer)})`);
      }
    },
    generateBundle() {
      for (const id of this.getModuleIds()) {
        const path = relative(process.cwd(), id.split('?')[0]!).replaceAll('\\', '/');
        if (/^(?:src\/(?:server|pos)\/|desktop\/)/.test(path)) {
          this.error(`Browser runtime cannot include ${path}`);
        }
      }
    },
  }],
  build: {
    manifest: true,
    rollupOptions: { input: { admin: 'index.html', pos: 'pos.html' } },
  },
});
