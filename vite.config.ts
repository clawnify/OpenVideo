import { defineConfig } from "vite";
import { build } from "esbuild";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: "standalone-music-map",
    async generateBundle() {
      const cli = await build({ entryPoints: ["scripts/music-map.mjs"], bundle: true, platform: "node", format: "esm", write: false });
      this.emitFile({ type: "asset", fileName: "music-map.mjs", source: cli.outputFiles[0].contents });
    },
  }],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    proxy: {
      "/api": { target: "http://localhost:8787", changeOrigin: true },
    },
  },
});
