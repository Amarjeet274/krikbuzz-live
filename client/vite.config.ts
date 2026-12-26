import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],

  server: {
    proxy: {
      "/api": {
        target: "https://krikbuzz-live-u1vo.onrender.com",
        changeOrigin: true,
      },

      "/ws": {
        target: "wss://krikbuzz-live-u1vo.onrender.com",
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
