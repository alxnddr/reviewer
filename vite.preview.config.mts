import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const ROOT = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: resolve(ROOT, "src/renderer"),
  server: { port: 13580, strictPort: true },
  resolve: {
    alias: { "@": resolve(ROOT, "src/renderer/src") },
    dedupe: ["react", "react-dom"],
  },
  worker: { format: "es" },
  plugins: [react(), tailwindcss()],
});
