import { defineConfig } from "vite";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    fs: { deny: [".env", ".env.*", "*.local.json", "*.{crt,pem,key}", "**/.git/**"] },
    cors: false,
    proxy: {
      "/api/": { target: `http://127.0.0.1:${process.env.PORT || 4317}`, changeOrigin: false },
    },
  },
  esbuild: { jsx: "automatic" },
});
