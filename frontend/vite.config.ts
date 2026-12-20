/** Configure the React build and proxy local /api calls to the FastAPI server. */

import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(() => {
  return {
    build: { outDir: fileURLToPath(new URL("./dist", import.meta.url)), emptyOutDir: true },
    plugins: [react()],
    server: {
      proxy: {
        "/api": {
          target: "http://localhost:8000",
          changeOrigin: true,
        },
      },
    },
  };
});
