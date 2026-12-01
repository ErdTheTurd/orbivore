import { defineConfig } from 'vite';

export default defineConfig({
  base: '/orbivore/',
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
