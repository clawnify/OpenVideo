import { defineConfig } from "vite";
import { build } from "esbuild";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: "standalone-music-map",
    async generateBundle() {
      for (const name of ["music-map", "song-map"]) {
        const cli = await build({ entryPoints: [`scripts/${name}.mjs`], bundle: true, platform: "node", format: "esm", write: false });
        this.emitFile({ type: "asset", fileName: name + ".mjs", source: cli.outputFiles[0].contents });
      }
    },
  }],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    proxy: {
      "/api": { target: "http://localhost:8787", changeOrigin: true },
    },
  },
});
