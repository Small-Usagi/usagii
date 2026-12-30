import { fileURLToPath } from 'node:url';
import solid from '@solidjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { localeSplit } from './vite-locale-split';

// Tauri expects a fixed port (devUrl in src-tauri/tauri.conf.json), optionally overridden
// via VITE_PORT for side-by-side isolated dev instances.
const port = Number(process.env.VITE_PORT ?? 1420);

// Solid's Chrome Performance tracks write a timing record for every component and effect, which more than doubles
// the time a page takes to draw. Off unless asked for: `SOLID_TRACKS=1 bun run dev`.
const performanceTracks = process.env.SOLID_TRACKS === '1';

const page = (name: string): string => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  plugins: [localeSplit(), tailwindcss(), solid({ performanceTracks })],
  clearScreen: false,
  server: { port, strictPort: true },
  build: {
    target: 'chrome120',
    // The app, and the small window over other apps while an agent controls the computer.
    rollupOptions: {
      input: { main: page('index.html'), 'control-pill': page('control-pill.html') },
    },
  },
});
