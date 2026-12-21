import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { peerIceQueue } from './scripts/peer-ice.ts'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [peerIceQueue(), react(), tailwindcss()],
  optimizeDeps: { exclude: ['peerjs'] },
  base: './', // relative path for GitHub Pages compatibility
})
