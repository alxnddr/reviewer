import { resolve } from "path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  main: {
    build: {
      sourcemap: true,
      rollupOptions: {
        output: { interop: "auto" },
      },
    },
  },
  preload: {
    build: {
      sourcemap: true,
    },
  },
  renderer: {
    server: {
      port: 13579,
      strictPort: true,
    },
    resolve: {
      alias: {
        "@": resolve("src/renderer/src"),
      },
      dedupe: ["react", "react-dom"],
    },
    optimizeDeps: {
      include: ["react", "react-dom", "@base-ui/react"],
    },
    worker: {
      format: "es",
    },
    plugins: [react(), tailwindcss()],
  },
});
