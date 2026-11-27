/**
 * 서버가 시작할 때 한 번: DB 연결·마이그레이션·보관 기간 삭제를 첫 요청을 기다리지 않고 한다.
 * 설정이 잘못되었으면(예: RETENTION_DAYS_DONE=abc, DATABASE_URL 형식) 여기서 오류를 내고 프로세스를 멈춘다.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { ctx } = await import("./src/lib/server");
  try {
    await ctx();
  } catch (e) {
    console.error(`startup failed: ${e instanceof Error ? e.message : "unknown error"}`);
    process.exit(1);
  }
}
