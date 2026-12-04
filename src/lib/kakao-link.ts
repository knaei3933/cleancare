import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { Db } from "./db";
import { hashToken } from "./crypto";
import { REF_RE } from "./flow";

/**
 * 카카오 사용자와 신청을 잇는 것 (feat/kakao-flow, 설계 §4.1·§6).
 *
 * - 카카오의 사용자 키(botUserKey)는 저장하지 않는다. HMAC-SHA256(KAKAO_LINK_KEY) 한 값(user_hash)만.
 * - 잇는 길은 둘뿐 (남이 알 수 있는 신청 번호·이름·전화로는 잇지 않는다):
 *   1) 카카오의 '신청하기' → 스킬이 낸 서명 자동연결 토큰 (/apply#e=, 30분, 한 번) 로 낸 신청
 *   2) /my(진짜 링크로 로그인한 사람)가 봇 버튼의 서명 토큰 (/my#e=, 30분, 한 번) 으로 잇는다
 *   3) 예비: /my(진짜 링크로 연 사람)가 낸 6자리 연결 코드 (10분, 한 번) 를 자기 카카오에서 친 때
 * - 보기 링크 (/my#v=): 카카오의 '내 신청'·대표의 안내 문구에 넣는 링크. 신청 번호·기한·세대(access_epoch)에 HMAC 서명.
 *   이 링크로는 보기와 견적 동의만 (취소·변경은 /my 의 원래 링크로. 오너 결정). 링크를 다시 만들면 세대가 올라 모두 무효.
 */

export const LINK_KEY_MIN_CHARS = 32;
export const APPLY_CODE_TTL_MS = 30 * 60_000;
export const LINK_CODE_TTL_MS = 10 * 60_000;
/** 봇이 답할 때 만드는 자동연결 토큰 (/apply#e=·/my#e=). 짧게 쓰고 한 번만 쓴다 */
export const ENTRY_TTL_MS = 30 * 60_000;
/** 카카오 '내 신청' 카드의 보기 링크 (설계: 2시간) */
export const VIEW_TTL_KAKAO_MS = 2 * 3600_000;
/** 번호·연락처로 연 /my 의 보기 링크. 카카오 카드와 같은 2시간 */
export const VIEW_TTL_RECOVERY_MS = 2 * 3600_000;
/** 대표가 복사해 1:1 채팅에 붙이는 안내 문구의 보기 링크 (채팅은 늦게 읽으므로 7일) */
export const VIEW_TTL_NOTICE_MS = 7 * 24 * 3600_000;

export type LinkKey = { key: string } | { key: null; tooShort: boolean };

/** KAKAO_LINK_KEY: 32자 이상. 없으면(또는 짧으면) 카카오 연결 기능은 꺼진다 (스킬은 503). 값은 어디에도 찍지 않는다 */
export function linkKeyFromEnv(env: Record<string, string | undefined>): LinkKey {
  const v = env.KAKAO_LINK_KEY?.trim() ?? "";
  if (v.length >= LINK_KEY_MIN_CHARS) return { key: v };
  return { key: null, tooShort: v.length > 0 };
}

const hmac = (key: string, msg: string) => createHmac("sha256", key).update(msg, "utf8").digest();

/** botUserKey → 저장하는 값 */
export function kakaoUserHash(key: string, botUserKey: string): string {
  return hmac(key, `kakao-user:${botUserKey}`).toString("hex");
}

/** 카카오가 주는 사용자 키의 모양 (설계 §2.2: 70자까지). 아니면 null */
export function botUserKeyOf(v: unknown): string | null {
  return typeof v === "string" && v.length >= 1 && v.length <= 128 && !/[\s\u0000-\u001f]/.test(v) ? v : null;
}

// ───────── 한 번용 코드 ─────────

/** 카카오 '신청하기' → 신청서 링크의 코드 (/apply#k=…). 그 카카오 사용자에 묶인다 */
export async function issueApplyCode(db: Db, userHash: string, now: Date): Promise<string> {
  const code = randomBytes(32).toString("base64url");
  await db.query("delete from kakao_link_codes where expires_at < $1", [new Date(now.getTime() - 24 * 3600_000)]);
  await db.query("insert into kakao_link_codes (code_hash, kind, user_hash, expires_at) values ($1, 'apply', $2, $3)", [
    hashToken(`apply:${code}`),
    userHash,
    new Date(now.getTime() + APPLY_CODE_TTL_MS),
  ]);
  return code;
}

// ───────── 봇 버튼의 서명 자동연결 토큰 ─────────

/**
 * 모양: e.<nonce 32자>.<기한(초, 36진)>.<HMAC 32자>. URL 의 hash 에 넣으므로 서버 로그·Referer 에 가지 않는다.
 * URL 에는 카카오 id·user_hash 도 넣지 않고, nonce 로만 DB 의 user_hash 를 찾는다.
 * 서명 = HMAC-SHA256(KAKAO_LINK_KEY, "entry|nonce|기한") 의 24바이트. DB 에는 토큰 전체의 sha256 만 남긴다.
 */
/**
 * purpose: entry = [내 신청] 등 일반 연결, apply = [신청서 작성] 전용. 신청 후 채팅 자동연결은
 * apply 목적의 미사용 토큰 증거만 본다 (다른 버튼을 누른 사람이 번호만으로 잇는 일을 줄인다).
 */
export async function issueEntryToken(db: Db, key: string, userHash: string, now: Date, ttlMs = ENTRY_TTL_MS, purpose: "entry" | "apply" = "entry"): Promise<string> {
  const nonce = randomBytes(24).toString("base64url");
  const exp = Math.floor((now.getTime() + ttlMs) / 1000).toString(36);
  const token = `e.${nonce}.${exp}.${entryMac(key, nonce, exp)}`;
  await db.query("delete from kakao_link_codes where kind = 'entry' and expires_at < $1", [new Date(now.getTime() - 24 * 3600_000)]);
  await db.query("insert into kakao_link_codes (code_hash, kind, user_hash, expires_at, purpose) values ($1, 'entry', $2, $3, $4)", [
    hashToken(`entry:${token}`),
    userHash,
    new Date(now.getTime() + ttlMs),
    purpose,
  ]);
  return token;
}

function entryMac(key: string, nonce: string, exp: string): string {
  return hmac(key, `entry|${nonce}|${exp}`).subarray(0, 24).toString("base64url");
}

export const ENTRY_TOKEN_RE = /^e\.[A-Za-z0-9_-]{32}\.[0-9a-z]{1,10}\.[A-Za-z0-9_-]{32}$/;

/** 모양·기한·서명만 본다 (DB 조회 전). 만족하면 token 을 그대로 DB 에서 한 번만 소진한다 */
export function verifyEntryToken(key: string, raw: unknown, now: Date): { token: string } | null {
  if (typeof raw !== "string" || !ENTRY_TOKEN_RE.test(raw)) return null;
  const [, nonce, exp, mac] = raw.split(".");
  const expMs = parseInt(exp, 36) * 1000;
  if (!Number.isFinite(expMs) || expMs <= now.getTime()) return null;
  const want = Buffer.from(entryMac(key, nonce, exp));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { token: raw };
}

export type EntryRedeemResult = { ok: true; userHash: string } | { ok: false; reason: "BAD" | "EXPIRED" | "USED" };

/** 서명 토큰 → 발급한 카카오 사용자의 user_hash. 같은 토큰은 두 번 쓸 수 없다 */
export async function redeemEntryToken(db: Db, raw: unknown, key: string, now: Date): Promise<EntryRedeemResult> {
  if (typeof raw === "string" && ENTRY_TOKEN_RE.test(raw)) {
    const expMs = parseInt(raw.split(".")[2], 36) * 1000;
    if (Number.isFinite(expMs) && expMs <= now.getTime()) return { ok: false, reason: "EXPIRED" };
  }
  const t = verifyEntryToken(key, raw, now);
  if (!t) return { ok: false, reason: "BAD" };
  const [row] = await db.query<{ user_hash: string; expires_at: Date; used_at: Date | null }>(
    "select user_hash, expires_at, used_at from kakao_link_codes where code_hash = $1 and kind = 'entry'",
    [hashToken(`entry:${t.token}`)],
  );
  if (!row) return { ok: false, reason: "BAD" };
  if (row.used_at) return { ok: false, reason: "USED" };
  if (row.expires_at <= now) return { ok: false, reason: "EXPIRED" };
  const [used] = await db.query<{ user_hash: string }>(
    "update kakao_link_codes set used_at = $2 where code_hash = $1 and kind = 'entry' and used_at is null and expires_at > $2 returning user_hash",
    [hashToken(`entry:${t.token}`), now],
  );
  return used ? { ok: true, userHash: used.user_hash } : { ok: false, reason: "USED" };
}

export type EntryLinkResult =
  | { ok: true; applicationId: string; already: boolean }
  | { ok: false; reason: "BAD" | "EXPIRED" | "USED" | "TAKEN" | "NEED_CONSENT" };

/**
 * /my 의 원래 링크로 로그인한 신청을, 봇 버튼 토큰의 카카오 사용자와 잇는다.
 * 토큰만으로는 신청을 볼 수 없다. 이 함수를 부르려면 token_hash 로 본인 확인이 먼저 성공해야 한다.
 */
export async function redeemEntryTokenForApplication(
  db: Db,
  raw: unknown,
  key: string,
  applicationId: string,
  applicationPrivacyVersion: string | null,
  now: Date,
  privacyVersion: string,
): Promise<EntryLinkResult> {
  if (applicationPrivacyVersion !== privacyVersion) return { ok: false, reason: "NEED_CONSENT" };
  return db.transaction(async (tx): Promise<EntryLinkResult> => {
    const r = await redeemEntryToken(tx, raw, key, now);
    if (!r.ok) return r;
    const [cur] = await tx.query<{ user_hash: string }>("select user_hash from kakao_links where application_id = $1 for update", [applicationId]);
    if (cur && cur.user_hash === r.userHash) return { ok: true, applicationId, already: true };
    if (cur) return { ok: false, reason: "TAKEN" };
    await tx.query("insert into kakao_links (application_id, user_hash, linked_at, linked_via) values ($1, $2, $3, 'signed_entry')", [applicationId, r.userHash, now]);
    return { ok: true, applicationId, already: false };
  });
}

/**
 * /my 의 '카카오톡 연결' → 6자리 연결 코드. 한 신청에 살아 있는 코드는 하나 (새로 만들면 앞의 것은 지운다).
 * 다른 신청의 살아 있는 코드와 겹치면 다시 뽑는다.
 */
export async function issueLinkCode(db: Db, applicationId: string, now: Date): Promise<{ code: string; expiresAt: Date }> {
  const expiresAt = new Date(now.getTime() + LINK_CODE_TTL_MS);
  return db.transaction(async (tx) => {
    await tx.query("delete from kakao_link_codes where (kind = 'link' and application_id = $1 and used_at is null) or expires_at < $2", [
      applicationId,
      new Date(now.getTime() - 24 * 3600_000),
    ]);
    for (let i = 0; i < 20; i++) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      const h = hashToken(`link:${code}`);
      const [hit] = await tx.query<{ expires_at: Date; used_at: Date | null }>("select expires_at, used_at from kakao_link_codes where code_hash = $1", [h]);
      if (hit && hit.used_at === null && hit.expires_at > now) continue;
      if (hit) await tx.query("delete from kakao_link_codes where code_hash = $1", [h]);
      await tx.query("insert into kakao_link_codes (code_hash, kind, application_id, expires_at) values ($1, 'link', $2, $3)", [h, applicationId, expiresAt]);
      return { code, expiresAt };
    }
    throw new Error("연결 코드를 만들지 못했습니다");
  });
}

export type RedeemResult = { ok: true; applicationId: string; already: boolean } | { ok: false; reason: "BAD_CODE" | "TAKEN" | "NEED_CONSENT" };

/**
 * 카카오에서 친 6자리 → 그 사용자와 신청을 잇는다 (한 번만, 10분 안).
 * 이미 다른 카카오 사용자에 이어진 신청이면 TAKEN (대표에게 문의. 덮어쓰지 않는다)
 * privacyVersion: 지금의 ① 개인정보 동의 판 (카카오 채널 식별값을 담은 판). 신청의 동의가 이것과 다르면 잇지 않는다 (NEED_CONSENT, 코드는 쓰지 않은 채로)
 */
export async function redeemLinkCode(db: Db, code: string, userHash: string, now: Date, privacyVersion: string): Promise<RedeemResult> {
  if (!/^\d{6}$/.test(code)) return { ok: false, reason: "BAD_CODE" };
  return db.transaction(async (tx): Promise<RedeemResult> => {
    const [pre] = await tx.query<{ v: string | null }>(
      `select a.consent_privacy_version as v from kakao_link_codes c join applications a on a.id = c.application_id
       where c.code_hash = $1 and c.kind = 'link' and c.used_at is null and c.expires_at > $2`,
      [hashToken(`link:${code}`), now],
    );
    if (pre && pre.v !== privacyVersion) return { ok: false, reason: "NEED_CONSENT" };
    const [c] = await tx.query<{ application_id: string }>(
      `update kakao_link_codes set used_at = $2, user_hash = $3
       where code_hash = $1 and kind = 'link' and used_at is null and expires_at > $2 and application_id is not null returning application_id`,
      [hashToken(`link:${code}`), now, userHash],
    );
    if (!c) return { ok: false, reason: "BAD_CODE" };
    const [cur] = await tx.query<{ user_hash: string }>("select user_hash from kakao_links where application_id = $1 for update", [c.application_id]);
    if (cur && cur.user_hash === userHash) return { ok: true, applicationId: c.application_id, already: true };
    if (cur) return { ok: false, reason: "TAKEN" };
    await tx.query("insert into kakao_links (application_id, user_hash, linked_at, linked_via) values ($1, $2, $3, 'link_code')", [c.application_id, userHash, now]);
    return { ok: true, applicationId: c.application_id, already: false };
  });
}

/** 연결 끊기 (/my 의 '카카오톡 연결 해제'). 끊은 것이 있으면 true */
export async function unlinkKakao(db: Db, applicationId: string): Promise<boolean> {
  return (await db.query("delete from kakao_links where application_id = $1 returning application_id", [applicationId])).length > 0;
}

// ───────── 보기 링크 (서명) ─────────

/**
 * 모양: <신청 번호>.<기한(초, 36진)>.<서명 32자>   예: CC7K3M2A.t1abc0.Xyz…
 * 서명 = HMAC(KAKAO_LINK_KEY, "view|번호|세대|기한") 의 앞 24바이트 (base64url 32자)
 */
export function signViewToken(key: string, refNo: string, epoch: number, expiresAt: Date): string {
  const exp = Math.floor(expiresAt.getTime() / 1000).toString(36);
  return `${refNo}.${exp}.${viewMac(key, refNo, epoch, exp)}`;
}

function viewMac(key: string, refNo: string, epoch: number, exp: string): string {
  return hmac(key, `view|${refNo}|${epoch}|${exp}`).subarray(0, 24).toString("base64url");
}

export const VIEW_TOKEN_RE = /^CC[0-9A-Z]{6}\.[0-9a-z]{1,10}\.[A-Za-z0-9_-]{32}$/;

/** 모양만 풀기 (DB 를 보기 전). 기한이 지났으면 expired */
export function parseViewToken(raw: unknown, now: Date): { refNo: string; exp: string; mac: string; expired: boolean } | null {
  if (typeof raw !== "string" || !VIEW_TOKEN_RE.test(raw)) return null;
  const [refNo, exp, mac] = raw.split(".");
  if (!REF_RE.test(refNo)) return null;
  const expMs = parseInt(exp, 36) * 1000;
  if (!Number.isFinite(expMs)) return null;
  return { refNo, exp, mac, expired: expMs <= now.getTime() };
}

/** 서명이 맞는가 (지금 세대로). 시간이 일정한 비교 */
export function viewMacMatches(key: string, t: { refNo: string; exp: string; mac: string }, epoch: number): boolean {
  const want = Buffer.from(viewMac(key, t.refNo, epoch, t.exp));
  const got = Buffer.from(t.mac);
  return want.length === got.length && timingSafeEqual(want, got);
}
