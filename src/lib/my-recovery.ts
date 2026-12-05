import { createHash, timingSafeEqual } from "node:crypto";
import type { Db } from "./db";
import type { ApplicationView } from "./applications";
import type { ApplicationData } from "./validation";

/** /my 번호·연락처 열기의 실패 잠금. 대표 로그인과 같은 DB 표를 쓰지만 key 접두사가 다르다 */
export const RECOVERY_MAX_FAILURES = 8;
export const RECOVERY_LOCK_BASE_MS = 15 * 60_000;
export const RECOVERY_LOCK_MAX_MS = 60 * 60_000;
/** 마지막 실패에서 하루가 지나면 이 기능의 실패 기록만 지운다 */
const FORGET_AFTER_MS = 24 * 3600_000;

export type RecoveryResult =
  | { ok: true; view: ApplicationView }
  | { ok: false; reason: "INVALID" | "LOCKED"; retryAfterMs?: number };

function key(kind: "source" | "ref", raw: string): string {
  return `my-recovery:${kind}:${createHash("sha256").update(raw).digest("hex")}`;
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a.trim().toLowerCase(), "utf8");
  const right = Buffer.from(b.trim().toLowerCase(), "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * 전화번호를 국내 모양의 숫자로 (본인 확인 비교 전용). 전각·하이픈·빈칸·괄호는 빼고,
 * +81/+82(또는 0081/0082)로 시작하면 국내의 0 으로 바꾼다 (+81 90… ↔ 090…, +82 10… ↔ 010…).
 * 전화번호 모양(숫자 9~15자리, 숫자와 + - ( ) . 빈칸만)이 아니면 null: 카카오톡 ID 속 숫자 몇 개로 맞는 일이 없게
 */
export function phoneKey(raw: string): string | null {
  const half = raw
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[－‐−–ー]/g, "-")
    .replace(/＋/g, "+")
    .replace(/（/g, "(")
    .replace(/）/g, ")");
  if (!/^\+?[0-9() .-]+$/.test(half)) return null;
  let d = half.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (/^8[12]/.test(d) && d.length >= 11) {
    const rest = d.slice(2);
    d = rest.startsWith("0") ? rest : `0${rest}`;
  }
  return d.length >= 9 && d.length <= 15 ? d : null;
}

function samePhone(saved: string, given: string): boolean {
  const left = phoneKey(saved);
  const right = phoneKey(given);
  return left !== null && left === right;
}

/** 신청서의 예전 연락처·카카오톡 ID·전화번호 중 하나와 같으면 본인 확인으로 본다 */
export function contactMatches(data: ApplicationData, given: string): boolean {
  const saved = [data.contact, data.kakaoId, data.phone].filter((x) => typeof x === "string" && x !== "");
  return saved.some((x) => sameText(x, given) || samePhone(x, given));
}

async function recordFailure(db: Db, lockKey: string, now: Date) {
  const [row] = await db.query<{ failures: number; lock_count: number }>(
    `insert into login_attempts (key, failures, lock_count, locked_until, updated_at) values ($1, 1, 0, null, $2)
     on conflict (key) do update set failures = login_attempts.failures + 1, updated_at = $2
     returning failures, lock_count`,
    [lockKey, now],
  );
  if (row.failures < RECOVERY_MAX_FAILURES) return;
  const lockCount = row.lock_count + 1;
  const ms = Math.min(RECOVERY_LOCK_BASE_MS * 2 ** (lockCount - 1), RECOVERY_LOCK_MAX_MS);
  await db.query("update login_attempts set locked_until = $2, lock_count = $3 where key = $1", [lockKey, new Date(now.getTime() + ms), lockCount]);
}

/**
 * 신청 번호 + 신청서 연락처로 보기 링크용 신청을 찾는다.
 * - 장소(IP /64)와 신청 번호 각각에 실패 수를 DB 에 남긴다. 8번 틀리면 맞는 값도 15분부터 잠긴다.
 * - 입력은 DB 값과 비교할 때만 쓰고, 성공·실패의 차이 밖으로 내보내지 않는다.
 */
export async function findForRecovery(
  db: Db,
  viewOfRefNo: (db: Db, refNo: string) => Promise<ApplicationView | null>,
  matches: (view: ApplicationView) => boolean,
  onVerified: (db: Db, view: ApplicationView) => Promise<void>,
  source: string,
  refNo: string,
): Promise<RecoveryResult> {
  const now = new Date();
  const sourceKey = key("source", source);
  const refKey = key("ref", refNo);
  return db.transaction(async (tx): Promise<RecoveryResult> => {
    await tx.query("delete from login_attempts where key like 'my-recovery:%' and updated_at < $1", [new Date(now.getTime() - FORGET_AFTER_MS)]);
    // 같은 장소·같은 번호의 동시 시도가 읽고 → 잠그기 사이에 서로를 피하게 두 고정 순서로 잠근다
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [sourceKey]);
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [refKey]);
    const locks = await tx.query<{ locked_until: Date }>(
      "select locked_until from login_attempts where key = any($1) and locked_until > $2 order by locked_until desc limit 1",
      [[sourceKey, refKey], now],
    );
    if (locks.length) return { ok: false, reason: "LOCKED", retryAfterMs: locks[0].locked_until.getTime() - now.getTime() };
    const view = await viewOfRefNo(tx, refNo);
    if (!view || !matches(view)) {
      await recordFailure(tx, sourceKey, now);
      await recordFailure(tx, refKey, now);
      return { ok: false, reason: "INVALID" };
    }
    // 성공으로 실패 수를 지우지 않는다: 한 번 열고 나서 번호를 바꿔 맞히기를 반복하지 못하게
    await onVerified(tx, view);
    return { ok: true, view };
  });
}
