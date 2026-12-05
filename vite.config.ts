import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

const rootDir = import.meta.dirname

export default defineConfig({
  root: path.resolve(rootDir, 'src/ui'),
  base: './',
  plugins: [react()],
  build: {
    outDir: path.resolve(rootDir, 'src/renderer-v2'),
    emptyOutDir: true,
    target: 'chrome130',
    sourcemap: false,
    rollupOptions: {
      input: {
        index: path.resolve(rootDir, 'src/ui/index.html'),
        popover: path.resolve(rootDir, 'src/ui/popover.html'),
      },
    },
  },
})
