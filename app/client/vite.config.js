import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 前端构建时把版本号写进代码里（New-Release.ps1 通过 VITE_APP_VERSION 传入）
export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(process.env.VITE_APP_VERSION || 'dev'),
  },
  server: {
    proxy: { '/api': 'http://localhost:3001' },
  },
});
