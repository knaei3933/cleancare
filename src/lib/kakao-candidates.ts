import { createHash } from "node:crypto";
import type { Db } from "./db";
import type { ApplicationService } from "./applications";
import { normalizeRefNo } from "./flow";
import { normalizePhone } from "./validation";
import { kakaoUserHash } from "./kakao-link";

/**
 * 카카오 상담 → 연결 후보. 원래 botUserKey·보낸 문장 원문은 저장하지 않는다.
 * - 저장 값: HMAC 사용자 해시 / 대표 화면용 랜덤이 아닌 고정 지문 / 마지막 문의 "최소 모양" / 시각
 * - 자동 연결은 신뢰할 수 있는 한 길만: 같은 user_hash 가 /apply 서명 토큰을 받은 뒤 30분 안에
 *   그 신청이 만들어졌고, 정확한 신청 번호가 유일할 때. 이름·전화는 대표 확인 후보로만 둔다.
 */

export const SIGHTING_WINDOW_MS = 14 * 24 * 3600_000;
/**
 * 채팅의 신청번호로 자동 연결하는 것은 신청 직후(24시간 안)만. 신청번호는 비밀이 아니므로
 * (배송 화면·안내문 등에 보인다) 시간이 지난 신청은 대표 확인(관리 화면)으로만 잇는다.
 */
export const AUTO_LINK_MAX_AGE_MS = 24 * 3600_000;
const SUMMARY_MAX_CHARS = 80;

export type KakaoContactIntent = { ref?: string; phone?: string; name?: string };
export type KakaoMessageSummary = { summary: string; chars: number };

export type KakaoSightingCandidate = {
  displayToken: string;
  summary: string;
  chars: number;
  lastSeenAt: Date;
  firstSeenAt: Date;
};

export function sightingDisplayToken(userHash: string): string {
  return createHash("sha256").update(`kakao-sighting-token:${userHash}`).digest("hex").slice(0, 32);
}

function fullwidthToHalf(v: string): string {
  return v.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[－‐−–]/g, "-").replace(/＋/g, "+");
}

export function contactIntentOf(utterance: string, params: Record<string, unknown> = {}): KakaoContactIntent {
  const out: KakaoContactIntent = {};
  const refs = Array.from(new Set(Array.from(utterance.toUpperCase().matchAll(/CC[0-9A-Z]{6}/g), (m) => m[0])));
  const paramRef = normalizeRefNo(params.ref);
  if (paramRef && !refs.includes(paramRef)) refs.unshift(paramRef);
  if (refs.length === 1) out.ref = refs[0];

  const paramPhone = typeof params.phone === "string" ? normalizePhone(params.phone) : null;
  if (paramPhone) {
    out.phone = paramPhone;
  } else {
    const half = fullwidthToHalf(utterance);
    const m = /(?:^|[^\dA-Za-z])(\+?\d[0-9() -]{8,24}\d)(?=$|[^\dA-Za-z])/.exec(half);
    const phone = m ? normalizePhone(m[1]) : null;
    if (phone) out.phone = phone;
  }

  const paramName = typeof params.name === "string" ? params.name.trim() : "";
  if (paramName.length >= 1 && paramName.length <= 50) {
    out.name = paramName;
  } else {
    const compact = utterance.trim();
    if (compact.length >= 1 && compact.length <= 30 && !/[\d@:/\\]/.test(compact)) out.name = compact;
  }
  return out;
}

export function summarizeKakaoMessage(raw: string): KakaoMessageSummary {
  const intent = contactIntentOf(raw);
  const chars = Array.from(raw.replace(/\s+/g, " ").trim()).length;
  const parts: string[] = [];
  if (intent.ref) parts.push("신청번호 1건");
  if (intent.phone) {
    const digits = intent.phone.replace(/\D/g, "");
    parts.push(`전화 ${digits.slice(0, 2)}**${digits.slice(-2)} (${digits.length}자리)`);
  }
  if (intent.name && !intent.ref && !intent.phone) parts.push(`이름 ${Array.from(intent.name)[0]}… (${chars}자)`);
  if (parts.length === 0) parts.push(chars ? `문의 ${chars}자` : "빈 메시지");
  return { summary: parts.join(" · ").slice(0, SUMMARY_MAX_CHARS), chars };
}

export async function recordKakaoSighting(db: Db, userHash: string, utterance: string, now: Date): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/i.test(userHash)) return false;
  const { summary, chars } = summarizeKakaoMessage(utterance);
  const displayToken = sightingDisplayToken(userHash);
  await db.query("delete from kakao_skill_sightings where last_seen_at < $1", [new Date(now.getTime() - SIGHTING_WINDOW_MS)]);
  await db.query(
    `insert into kakao_skill_sightings (user_hash, display_token, last_message, message_chars, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, $5, $5)
     on conflict (user_hash) do update set
       display_token = excluded.display_token,
       last_message = excluded.last_message,
       message_chars = excluded.message_chars,
       last_seen_at = excluded.last_seen_at`,
    [userHash, displayToken, summary, chars, now],
  );
  return true;
}

export async function recentKakaoCandidates(db: Db, applicationId: string, now: Date, limit = 8): Promise<KakaoSightingCandidate[]> {
  const since = new Date(now.getTime() - SIGHTING_WINDOW_MS);
  return db.query<KakaoSightingCandidate>(
    `select s.display_token as "displayToken", s.last_message as summary, s.message_chars as chars,
            s.last_seen_at as "lastSeenAt", s.first_seen_at as "firstSeenAt"
     from kakao_skill_sightings s
     where s.last_seen_at > $2
       and not exists (select 1 from kakao_links l where l.user_hash = s.user_hash and l.application_id = $1)
       and not exists (select 1 from kakao_links l where l.user_hash = s.user_hash)
     order by s.last_seen_at desc
     limit $3`,
    [applicationId, since, limit],
  );
}

export type AutoLinkResult =
  | { ok: true; applicationId: string; already: boolean }
  | { ok: false; reason: "BAD" | "NO_EVIDENCE" | "TAKEN" | "NEED_CONSENT" };

/** 같은 카카오 사용자가 /apply 서명 토큰을 받은 뒤 만들어진 신청에만, 정확한 번호 확인 후 자동으로 잇는다 */
export async function autoLinkByApplyEvidence(
  db: Db,
  userHash: string,
  applicationId: string,
  privacyVersion: string,
  now: Date,
): Promise<AutoLinkResult> {
  return db.transaction(async (tx): Promise<AutoLinkResult> => {
    const [app] = await tx.query<{ status: string; completed_at: Date | null; privacy: string | null }>(
      "select status, completed_at, consent_privacy_version as privacy from applications where id = $1 for update",
      [applicationId],
    );
    if (!app || app.status === "cancelled" || app.status === "rejected" || app.completed_at) return { ok: false, reason: "BAD" };
    if (app.privacy !== privacyVersion) return { ok: false, reason: "NEED_CONSENT" };
    const [cur] = await tx.query<{ user_hash: string }>("select user_hash from kakao_links where application_id = $1 for update", [applicationId]);
    if (cur && cur.user_hash === userHash) return { ok: true, applicationId, already: true };
    if (cur) return { ok: false, reason: "TAKEN" };
    const [evidence] = await tx.query<{ code_hash: string }>(
      `select c.code_hash from kakao_link_codes c join applications a on a.id = $2
       where c.kind = 'entry' and c.user_hash = $1 and c.used_at is null
         and c.purpose = 'apply'
         and c.expires_at > a.created_at and c.expires_at < a.created_at + interval '31 minutes'
         and a.created_at > $3
       limit 1`,
      [userHash, applicationId, new Date(now.getTime() - AUTO_LINK_MAX_AGE_MS)],
    );
    if (!evidence) return { ok: false, reason: "NO_EVIDENCE" };
    await tx.query("insert into kakao_links (application_id, user_hash, linked_at, linked_via) values ($1, $2, $3, 'signed_entry')", [applicationId, userHash, now]);
    return { ok: true, applicationId, already: false };
  });
}

export type ManualLinkResult =
  | { ok: true; applicationId: string; already: boolean }
  | { ok: false; reason: "BAD" | "NO_SIGHTING" | "TAKEN" | "NEED_CONSENT" };

/** 대표가 목록에서 고른 user_hash 지문으로만 잇는다. 연결 해제는 고객과 같은 kakao_links 삭제 경로를 쓴다 */
export async function linkByAdminSelectedSighting(
  db: Db,
  displayToken: string,
  applicationId: string,
  privacyVersion: string,
  now: Date,
): Promise<ManualLinkResult> {
  if (!/^[0-9a-f]{32}$/.test(displayToken)) return { ok: false, reason: "BAD" };
  return db.transaction(async (tx): Promise<ManualLinkResult> => {
    const [sighting] = await tx.query<{ user_hash: string }>(
      "select user_hash from kakao_skill_sightings where display_token = $1 and last_seen_at > $2",
      [displayToken, new Date(now.getTime() - SIGHTING_WINDOW_MS)],
    );
    if (!sighting) return { ok: false, reason: "NO_SIGHTING" };
    const [app] = await tx.query<{ status: string; completed_at: Date | null; privacy: string | null }>(
      "select status, completed_at, consent_privacy_version as privacy from applications where id = $1 for update",
      [applicationId],
    );
    if (!app || app.status === "cancelled" || app.status === "rejected" || app.completed_at) return { ok: false, reason: "BAD" };
    if (app.privacy !== privacyVersion) return { ok: false, reason: "NEED_CONSENT" };
    const [cur] = await tx.query<{ user_hash: string }>("select user_hash from kakao_links where application_id = $1 for update", [applicationId]);
    if (cur && cur.user_hash === sighting.user_hash) return { ok: true, applicationId, already: true };
    if (cur) return { ok: false, reason: "TAKEN" };
    await tx.query("insert into kakao_links (application_id, user_hash, linked_at, linked_via) values ($1, $2, $3, 'admin')", [applicationId, sighting.user_hash, now]);
    return { ok: true, applicationId, already: false };
  });
}

/** 연결 화면이 실패해도 신청·로그인을 막지 않게: 여기서 null 은 AI 답을 그대로 통과시킨다 */
export async function handleUnlinkedContactMessage(
  db: Db,
  svc: ApplicationService,
  key: string,
  botUserKey: unknown,
  utterance: string,
  privacyVersion: string,
  now: Date,
): Promise<AutoLinkResult | null> {
  if (typeof botUserKey !== "string" || !/^[^\s]{1,128}$/.test(botUserKey)) return null;
  const userHash = kakaoUserHash(key, botUserKey);
  const apps = await svc.listForKakaoUser(userHash);
  if (apps.length > 0) return null;
  await recordKakaoSighting(db, userHash, utterance, now);
  const intent = contactIntentOf(utterance);
  if (!intent.ref) return null;
  const app = await svc.getByRefNo(intent.ref);
  if (!app) return null;
  const r = await autoLinkByApplyEvidence(db, userHash, app.id, privacyVersion, now);
  return r;
}
