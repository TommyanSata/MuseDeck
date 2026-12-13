import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8')) as {
  version?: string;
};

export default defineConfig({
  plugins: [react()],
  base: './',
  define: {
    __MUSEDECK_APP_VERSION__: JSON.stringify(pkg.version || '1.0.0')
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        mobile: path.resolve(__dirname, 'mobile.html')
      }
    }
  },
  server: {
    host: '127.0.0.1',
    port: 5173
  }
});
