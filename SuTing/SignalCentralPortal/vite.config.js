import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localAdminPlugin } from './local-access.mjs';

export default defineConfig({
  // The API and this client run in one process (server.mjs); no proxy needed.
  plugins: [localAdminPlugin, react()],
  // Browsers built into TVs are often a few years old.
  build: { target: 'chrome94', cssTarget: 'chrome94' }
});
