import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * RS-D4 (계획서 §4.4~§4.5) — api same-origin 정적 호스팅(/portal prefix).
 * base: 빌드 산출물의 자산 URL이 /portal/ 아래로 생성된다.
 */
export default defineConfig({
  plugins: [react()],
  base: "/portal/",
  build: { outDir: "dist", sourcemap: false },
  server: { port: 5173 },
});