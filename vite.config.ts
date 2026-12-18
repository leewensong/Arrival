import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// 画廊页不加载 3D 运行时：查看器路由用 lazy 拆包（见 src/App.tsx）。
export default defineConfig({
  plugins: [react()],
  build: {
    target: "es2022",
    // three + Spark（含 wasm）体积较大且必须单独成包，这里只放宽告警阈值。
    chunkSizeWarningLimit: 4000,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
