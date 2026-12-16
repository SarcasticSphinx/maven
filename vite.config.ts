import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// Pages: the board (index), settings, the notch island, the click-through screen overlay, extra boards, the notes library.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: {
    target: "safari16",
    rollupOptions: {
      input: {
        index: resolve(__dirname, "index.html"),
        settings: resolve(__dirname, "settings.html"),
        overlay: resolve(__dirname, "overlay.html"),
        island: resolve(__dirname, "island.html"),
        sheet: resolve(__dirname, "sheet.html"),
        notes: resolve(__dirname, "notes.html"),
      },
    },
  },
});
