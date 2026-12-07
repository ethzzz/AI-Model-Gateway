import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const target = process.env.GATEWAY_DEV_TARGET ?? "http://127.0.0.1:4178";

export default defineConfig({
  plugins: [react()],
  base: "./",
  server: {
    host: "127.0.0.1",
    proxy: {
      "/admin/": target,
      "/v1/": target,
      "/healthz": target,
    },
  },
});
