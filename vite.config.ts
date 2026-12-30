import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  publicDir: "publico",
  plugins: [react()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    // A política de segurança só aceita arquivos do próprio servidor, então nada vira data URI.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
