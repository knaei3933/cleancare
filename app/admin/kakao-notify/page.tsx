import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import { AdminShell } from "../AdminShell";
import { connectKakaoNotifyAction, disconnectKakaoNotifyAction, testKakaoNotifyAction } from "./actions";

export const dynamic = "force-dynamic";

/** 결과 코드 → 대표에게 보이는 말 (모르는 코드는 그대로 보이지 않고 일반 문구로) */
const RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "카카오톡과 연결했습니다. [테스트 알림 보내기] 로 확인해 보세요." },
  disconnected: { ok: true, text: "연결을 끊었습니다. 알림이 더 가지 않습니다." },
  test_ok: { ok: true, text: "테스트 알림을 보냈습니다. 카카오톡의 '나와의 채팅'을 확인해 주세요." },
  test_failed: { ok: false, text: "테스트 알림을 보내지 못했습니다. 아래의 마지막 보내기 결과를 확인해 주세요." },
  denied: { ok: false, text: "카카오 로그인에서 동의하지 않아 연결하지 못했습니다." },
  bad_state: { ok: false, text: "연결 요청이 오래되었거나 올바르지 않습니다. 다시 [카카오 알림 연결] 을 눌러 주세요." },
  scope_missing: { ok: false, text: "'카카오톡 메시지 전송' 동의가 없어 연결하지 못했습니다. 다시 연결하면서 동의해 주세요." },
  not_configured: { ok: false, text: "서버에 카카오 알림 설정(KAKAO_NOTIFY_REST_API_KEY 등)이 없습니다." },
};

const CODE_TEXT: Record<string, string> = {
  not_connected: "연결되지 않음",
  reconnect_needed: "다시 연결 필요",
  network: "카카오에 닿지 않음",
};

const jst = (d: Date | null) =>
  d ? new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" }).format(new Date(d)) : "—";

export default async function KakaoNotifyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const s = await kakaoNotify.status();
  const r = (await searchParams).r;
  const key = typeof r === "string" ? r : "";
  const result = key ? (RESULT[key] ?? { ok: false, text: "연결하지 못했습니다. 잠시 뒤 다시 해 주세요." }) : null;
  return (
    <AdminShell current="kakao-notify">
      <h1>카카오 알림 연결</h1>
      <p className="muted">
        고객이 신청·변경·취소·견적 동의·문의·배송일 확정/거절을 하거나 카카오톡 상담에서 상담원을 찾으면 대표님의 카카오톡 &lsquo;나와의 채팅&rsquo;으로 짧게 알려 드립니다. 대표님의 동작에는 알리지 않습니다. 바뀐 칸은 이름만 보이고 값(주소·전화 등)은 보내지 않습니다.
      </p>
      {result && (
        <p role="status" className={result.ok ? "banner banner-ok" : "banner banner-error"}>
          {result.text}
        </p>
      )}
      {!s.configured ? (
        <p className="banner banner-error">서버에 카카오 알림 설정(KAKAO_NOTIFY_REST_API_KEY · KAKAO_NOTIFY_TOKEN_KEY)이 없어 꺼져 있습니다.</p>
      ) : (
        <>
          <p>
            지금: <b>{s.connected ? "연결됨" : s.needsReconnect ? "끊김 — 다시 연결해 주세요" : "연결되지 않음"}</b>
            {s.connected && (
              <>
                <br />
                <span className="muted">
                  연결한 때 {jst(s.connectedAt)} · 다시 연결이 필요한 때 {jst(s.refreshExpiresAt)} (그 전에 자동으로 늘어납니다)
                </span>
              </>
            )}
            <br />
            마지막 보내기:{" "}
            <b>{s.lastSendAt ? `${jst(s.lastSendAt)} · ${s.lastSendOk ? "성공" : `실패 (${CODE_TEXT[s.lastSendCode ?? ""] ?? s.lastSendCode ?? "알 수 없음"})`}` : "아직 없음"}</b>
          </p>
          {s.needsReconnect && <p className="banner banner-error" role="alert">카카오 연결이 끊겼습니다. 다시 연결해 주세요.</p>}
          <div className="actions">
            <form action={connectKakaoNotifyAction}>
              <button type="submit" className="primary">
                {s.connected ? "카카오 알림 다시 연결" : "카카오 알림 연결"}
              </button>
            </form>
            {s.connected && (
              <>
                <form action={testKakaoNotifyAction}>
                  <button type="submit">테스트 알림 보내기</button>
                </form>
                <form action={disconnectKakaoNotifyAction}>
                  <button type="submit">연결 끊기</button>
                </form>
              </>
            )}
          </div>
        </>
      )}
    </AdminShell>
  );
}
