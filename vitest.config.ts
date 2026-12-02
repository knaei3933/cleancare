import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  // 신청서 부품(.tsx)을 테스트에서 그리려고: tsconfig 는 Next 용 jsx: "preserve" 이므로 여기서만 바꾼다 (fix/partner-agents)
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { alias: { "@": path.resolve(import.meta.dirname) } },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 30000 },
});
