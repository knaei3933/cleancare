import { ctx, requireAdminOrRedirect } from "@/src/lib/server";
import type { RecipientStatus } from "@/src/lib/kakao-notify";
import { AdminShell } from "../AdminShell";
import {
  connectKakaoNotifyAction,
  disconnectKakaoNotifyAction,
  reconnectKakaoNotifyAction,
  revokeInviteAction,
  testAllKakaoNotifyAction,
  testKakaoNotifyAction,
} from "./actions";
import { InviteForm } from "./InviteForm";

export const dynamic = "force-dynamic";

/** 결과 코드 → 대표에게 보이는 말 (모르는 코드는 그대로 보이지 않고 일반 문구로) */
const RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "카카오톡과 연결했습니다. 그 사람의 [테스트 알림] 으로 확인해 보세요." },
  disconnected: { ok: true, text: "연결을 끊었습니다. 그 사람에게는 알림이 더 가지 않습니다." },
  test_ok: { ok: true, text: "테스트 알림을 보냈습니다. 카카오톡의 '나와의 채팅'을 확인해 주세요." },
  test_all_ok: { ok: true, text: "모두에게 테스트 알림을 보냈습니다." },
  test_some_failed: { ok: false, text: "몇 사람에게는 보내지 못했습니다. 아래 표의 마지막 보내기를 확인해 주세요." },
  test_failed: { ok: false, text: "테스트 알림을 보내지 못했습니다. 아래 표의 마지막 보내기를 확인해 주세요." },
  test_none: { ok: false, text: "연결된 사람이 없습니다." },
  invite_revoked: { ok: true, text: "초대를 거두었습니다. 그 링크는 더 열리지 않습니다." },
  denied: { ok: false, text: "카카오 로그인에서 동의하지 않아 연결하지 못했습니다." },
  bad_state: { ok: false, text: "연결 요청이 오래되었거나 올바르지 않습니다. 다시 연결을 눌러 주세요." },
  scope_missing: { ok: false, text: "'카카오톡 메시지 전송' 동의가 없어 연결하지 못했습니다. 다시 연결하면서 동의해 주세요." },
  bad_label: { ok: false, text: "부르는 이름을 1~20자로 적어 주세요." },
  too_many: { ok: false, text: "받는 사람이 너무 많습니다 (10명까지). 먼저 연결을 끊어 주세요." },
  recipient_gone: { ok: false, text: "그 연결은 이미 끊겼습니다." },
  not_configured: { ok: false, text: "서버에 카카오 알림 설정(KAKAO_NOTIFY_REST_API_KEY 등)이 없습니다." },
};

const CODE_TEXT: Record<string, string> = {
  not_connected: "연결되지 않음",
  reconnect_needed: "다시 연결 필요",
  network: "카카오에 닿지 않음",
};

const jst = (d: Date | null) =>
  d ? new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" }).format(new Date(d)) : "—";

const lastSend = (p: RecipientStatus) =>
  p.lastSendAt
    ? `${jst(p.lastSendAt)} · ${p.lastSendOk ? "성공" : `실패 (${(p.lastSendCode && Object.hasOwn(CODE_TEXT, p.lastSendCode) ? CODE_TEXT[p.lastSendCode] : p.lastSendCode) ?? "알 수 없음"})`}`
    : "아직 없음";

export default async function KakaoNotifyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminOrRedirect();
  const { kakaoNotify } = await ctx();
  const s = await kakaoNotify.status();
  const r = (await searchParams).r;
  const key = typeof r === "string" ? r : "";
  const result = key ? ((Object.hasOwn(RESULT, key) ? RESULT[key] : null) ?? { ok: false, text: "연결하지 못했습니다. 잠시 뒤 다시 해 주세요." }) : null;
  const broken = s.recipients.filter((p) => p.needsReconnect);
  return (
    <AdminShell current="kakao-notify">
      <h1>카카오 알림 연결</h1>
      <p className="muted">
        고객이 신청·변경·취소·견적 동의·문의·배송일 확정/거절을 하거나 카카오톡 상담에서 상담원을 찾으면, 연결된 모든 사람의 카카오톡 &lsquo;나와의 채팅&rsquo;으로 짧게 알려 드립니다. 대표님의 동작에는 알리지 않습니다. 바뀐 칸은 이름만 보이고 값(주소·전화 등)은 보내지 않습니다.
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
          {broken.length > 0 && (
            <p className="banner banner-error" role="alert">
              카카오 연결이 끊긴 사람이 있습니다 ({broken.map((p) => p.label).join(", ")}). 그 사람이 다시 연결해야 알림이 갑니다.
            </p>
          )}
          <h2>받는 사람</h2>
          {s.recipients.length === 0 ? (
            <p>아직 연결된 사람이 없습니다.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="apps">
                <thead>
                  <tr>
                    <th>이름</th>
                    <th>상태</th>
                    <th>연결한 때</th>
                    <th>다시 연결이 필요한 때</th>
                    <th>마지막 보내기</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {s.recipients.map((p) => (
                    <tr key={p.id}>
                      <td>{p.label}</td>
                      <td>{p.connected ? "연결됨" : <b>끊김 — 다시 연결</b>}</td>
                      <td>{jst(p.connectedAt)}</td>
                      <td>{jst(p.refreshExpiresAt)}</td>
                      <td>{lastSend(p)}</td>
                      <td>
                        <div className="actions" style={{ margin: 0 }}>
                          {p.connected && (
                            <form action={testKakaoNotifyAction}>
                              <input type="hidden" name="id" value={p.id} />
                              <button type="submit">테스트 알림</button>
                            </form>
                          )}
                          {!p.connected && (
                            <form action={reconnectKakaoNotifyAction}>
                              <input type="hidden" name="id" value={p.id} />
                              <button type="submit" title="이 브라우저의 카카오 계정으로 다시 연결합니다 (그 사람 본인이 할 때)">
                                이 브라우저로 다시 연결
                              </button>
                            </form>
                          )}
                          <form action={disconnectKakaoNotifyAction}>
                            <input type="hidden" name="id" value={p.id} />
                            <button type="submit">연결 끊기</button>
                          </form>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted">&lsquo;다시 연결이 필요한 때&rsquo; 전에는 알림을 보낼 때 자동으로 늘어납니다.</p>
          {s.recipients.length > 0 && (
            <form action={testAllKakaoNotifyAction} className="actions">
              <button type="submit">모두에게 테스트 알림</button>
            </form>
          )}

          <h2>다른 사람 초대 (관리 화면에 못 들어오는 분)</h2>
          <p className="muted">
            링크를 받은 분이 열면 카카오 로그인·동의를 거쳐 그분의 &lsquo;나와의 채팅&rsquo;으로 같은 알림이 갑니다. 링크는 한 번만 쓸 수 있고 24시간 뒤에 끝납니다.
          </p>
          <InviteForm />
          {s.openInvites.length > 0 && (
            <>
              <h3>아직 쓰지 않은 초대</h3>
              <ul>
                {s.openInvites.map((i) => (
                  <li key={i.id}>
                    {i.label} · 만든 때 {jst(i.createdAt)} · 끝나는 때 {jst(i.expiresAt)}{" "}
                    <form action={revokeInviteAction} style={{ display: "inline" }}>
                      <input type="hidden" name="id" value={i.id} />
                      <button type="submit">거두기</button>
                    </form>
                  </li>
                ))}
              </ul>
            </>
          )}

          <h2>이 브라우저의 카카오 계정 연결</h2>
          <p className="muted">대표님 본인처럼 이 관리 화면을 쓰는 분은 여기서 바로 연결할 수 있습니다.</p>
          <form action={connectKakaoNotifyAction} className="form">
            <div className="field">
              <label htmlFor="connect-label">부르는 이름 (예: 대표)</label>
              <input id="connect-label" name="label" maxLength={20} required autoComplete="off" />
            </div>
            <button type="submit" className="primary">
              카카오 알림 연결
            </button>
          </form>
        </>
      )}
    </AdminShell>
  );
}
