import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localAdminPlugin } from './local-access.mjs';

export default defineConfig({
  plugins: [localAdminPlugin, react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3002'
    }
  }
});
