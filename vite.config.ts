import solid from "vite-plugin-solid";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [solid()],
  clearScreen: false,
  server: { port: 5317, strictPort: true, watch: { ignored: ["**/src-tauri/**", "**/.local/**"] } },
  // Nothing is inlined: the content security policy refuses data: fonts.
  build: { target: "chrome120", sourcemap: false, assetsInlineLimit: 0 },
  // Component tests opt in with a "@vitest-environment jsdom" comment.
  test: { environment: "node", include: ["src/**/*.test.{ts,tsx}"] },
});
