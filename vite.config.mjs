import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * Three pages, not one app: the HR interface, the sign-in page and the
 * employee portal are separate documents, so each is its own entry and a
 * person only downloads the one they are looking at.
 *
 * In development Vite serves the pages and proxies /api to the Express
 * server, so the browser still sees one origin and the session cookies —
 * httpOnly and SameSite=Strict — keep working exactly as they do in
 * production. Run both with `npm run dev`.
 */
const API_TARGET = process.env.API_TARGET || 'http://127.0.0.1:8080';

export default defineConfig({
  root: 'app',
  publicDir: 'public',          // app/public/** is copied as-is, keeping /brand/* stable
  base: '/',
  appType: 'mpa',

  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    // No inline anything: the Content Security Policy has no 'unsafe-inline',
    // so a stylesheet smuggled into a <style> tag would be blocked at runtime.
    cssCodeSplit: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'app/index.html'),
        login: resolve(__dirname, 'app/login.html'),
        portal: resolve(__dirname, 'app/portal.html')
      }
    }
  },

  server: {
    port: 5173,
    strictPort: true,
    // NO_OPEN=1 keeps a browser window from being launched (CI, scripts).
    open: process.env.NO_OPEN ? false : '/login',
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: false,      // keep the Host header, so the origin check still matches
        secure: false
      }
    }
  },

  preview: {
    port: 4173,
    proxy: { '/api': { target: API_TARGET, changeOrigin: false } }
  }
});
