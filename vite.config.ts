import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // Generated HTML and private browser profiles are not application entry points.
  optimizeDeps: { entries: ["index.html"] },
  server: { port: 5174, strictPort: true },
});
