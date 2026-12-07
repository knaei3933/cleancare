import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "./db";
import { hashToken, looksLikeToken, newToken } from "./crypto";
import type { CustomerEvent, CustomerEventKind } from "./customer-events";
import { FIELD_LABELS } from "./field-labels";

/**
 * 대표의 카카오톡 "나와의 채팅" 알림 (카카오 REST API "나에게 보내기", 무료).
 *
 * - 대표 본인이 관리 화면의 [카카오 알림 연결] 로 카카오 로그인(동의 항목 talk_message)을 하면
 *   access/refresh 토큰을 AES-256-GCM 으로 암호화해 DB(kakao_notify) 한 줄에 둔다. 키는 KAKAO_NOTIFY_TOKEN_KEY.
 * - 고객의 동작(ApplicationService.onCustomerEvent)마다 짧은 한국어 한 통. 바뀐 칸의 "이름"만 (값은 넣지 않는다).
 * - 같은 신청의 같은 종류가 1분 안에 이어지면 한 통으로 묶는다 (첫 소식에서 1분 뒤에 보낸다).
 * - access 가 끝나면 refresh 로 다시 받는다. 카카오가 새 refresh(남은 기간 1개월 미만일 때)를 주면 그것도 저장.
 *   refresh 도 끝났거나 거절되면 needs_reconnect → 관리 화면에 "다시 연결해 주세요".
 * - 보내기에 실패해도 고객의 처리에는 영향이 없다. 로그는 한 줄 (토큰·개인정보 없이 종류와 코드만).
 *
 * feat/kakao-notify-multi: 받는 사람이 여럿 (kakao_notify_recipients, 한 사람 한 줄. 관리자가 붙인 부르는 이름).
 * - 소식은 이어진 모두에게. 한 사람이 실패(토큰 끝남 등)해도 다른 사람에게는 보낸다. 마지막 보내기는 사람마다.
 * - 대표는 관리 화면에서 바로 연결한다 (/admin/kakao-notify/callback). 관리 화면에 못 들어오는 사람(지인)은
 *   초대 링크 (공개 쪽 /kakao-notify/join?t=…, 한 번만·24시간, DB 에는 해시만) → 카카오 로그인 → /kakao-notify/callback.
 * - 예전의 한 줄(kakao_notify)은 마이그레이션이 한 번만 1 번 사람("대표")으로 옮긴다 (db.ts).
 */

export const KAKAO_AUTH_URL = "https://kauth.kakao.com/oauth/authorize";
export const KAKAO_TOKEN_URL = "https://kauth.kakao.com/oauth/token";
export const KAKAO_MEMO_URL = "https://kapi.kakao.com/v2/api/talk/memo/default/send";
export const KAKAO_LOGOUT_URL = "https://kapi.kakao.com/v1/user/logout";
export const NOTIFY_SCOPE = "talk_message";
export const CALLBACK_PATH = "/admin/kakao-notify/callback";
/** 공개 쪽 (초대 받은 사람). 공개 입구가 여는 것은 이 둘뿐 (src/lib/public-entry.mjs) */
export const PUBLIC_JOIN_PATH = "/kakao-notify/join";
export const PUBLIC_CALLBACK_PATH = "/kakao-notify/callback";
/** 초대 링크로 연 브라우저에만 state 를 묶는 쿠키 (공개 쪽 /kakao-notify 아래만) */
export const JOIN_STATE_COOKIE = "kn_state";
const DEFAULT_ADMIN_BASE = "https://cleancare-admin.package-lab.com";
const DEFAULT_PUBLIC_BASE = "https://cleancare.package-lab.com";

export const INVITE_TTL_MS = 24 * 3600_000;
/** 받는 사람·열린 초대의 수의 한도 (잘못 누른 것이 쌓이지 않게) */
export const MAX_RECIPIENTS = 10;
export const MAX_OPEN_INVITES = 10;
export const LABEL_MAX = 20;

const STATE_TTL_MS = 10 * 60_000;
const ACCESS_SKEW_MS = 60_000;
const FETCH_TIMEOUT_MS = 5000;
export const COALESCE_MS = 60_000;
/** 카카오 텍스트 템플릿의 글자 수 한도 */
const TEXT_MAX = 200;
const INQUIRY_CHARS = 60;

export type KakaoNotifyConfig = {
  restApiKey: string;
  clientSecret: string | null;
  /** AES-256-GCM 키 (32바이트) */
  tokenKey: Buffer;
  /** 관리 화면의 origin (버튼 링크·Redirect URI). 끝의 / 없이 */
  adminBase: string;
  redirectUri: string;
  /** 공개 쪽의 origin (초대 링크·초대의 Redirect URI). KAKAO_NOTIFY_PUBLIC_BASE */
  publicBase: string;
  publicRedirectUri: string;
};

/** https 의 origin 만. 아니면 기본 */
function httpsOrigin(raw: string | undefined, fallback: string): string {
  const v = (raw ?? "").trim();
  if (!v) return fallback;
  try {
    const u = new URL(v);
    if (u.protocol === "https:" && !u.username && !u.password) return u.origin;
  } catch {
    // 모양이 틀리면 기본 주소
  }
  return fallback;
}

/**
 * KAKAO_NOTIFY_REST_API_KEY 가 없으면 null (알림 끔). 있으면 KAKAO_NOTIFY_TOKEN_KEY(32바이트, base64 또는 hex 64자)가 필요하다.
 * 관리 화면의 주소는 KAKAO_NOTIFY_ADMIN_BASE (https 일 때, origin 만). 없으면 cleancare-admin 의 주소. APP_BASE_URL 은 보지 않는다.
 * 초대 링크의 주소는 KAKAO_NOTIFY_PUBLIC_BASE (https 일 때, origin 만). 없으면 cleancare 의 공개 주소.
 * 카카오 앱에 등록한 Redirect URI 와 같아야 한다. 값은 오류 문구에 넣지 않는다.
 */
export function kakaoNotifyConfigFromEnv(env: Record<string, string | undefined>): KakaoNotifyConfig | null {
  const restApiKey = (env.KAKAO_NOTIFY_REST_API_KEY ?? "").trim();
  if (!restApiKey) return null;
  if (!/^[A-Za-z0-9]{16,64}$/.test(restApiKey)) throw new Error("KAKAO_NOTIFY_REST_API_KEY 의 모양이 아닙니다 (카카오 앱의 REST API 키)");
  const rawKey = (env.KAKAO_NOTIFY_TOKEN_KEY ?? "").trim();
  let tokenKey: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(rawKey)) tokenKey = Buffer.from(rawKey, "hex");
  else if (/^[A-Za-z0-9+/_-]{43,44}={0,2}$/.test(rawKey)) tokenKey = Buffer.from(rawKey.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (!tokenKey || tokenKey.length !== 32) throw new Error("KAKAO_NOTIFY_TOKEN_KEY 는 32바이트 키 (base64 또는 hex 64자) 로 적습니다");
  const secret = (env.KAKAO_NOTIFY_CLIENT_SECRET ?? "").trim();
  // APP_BASE_URL 은 쓰지 않는다: 공개 쪽 주소일 수 있고, 그러면 Redirect URI 가 공개 쪽(관리 화면 404)이 된다
  const adminBase = httpsOrigin(env.KAKAO_NOTIFY_ADMIN_BASE, DEFAULT_ADMIN_BASE);
  const publicBase = httpsOrigin(env.KAKAO_NOTIFY_PUBLIC_BASE, DEFAULT_PUBLIC_BASE);
  return {
    restApiKey,
    clientSecret: secret || null,
    tokenKey,
    adminBase,
    redirectUri: `${adminBase}${CALLBACK_PATH}`,
    publicBase,
    publicRedirectUri: `${publicBase}${PUBLIC_CALLBACK_PATH}`,
  };
}

// ───────── 암호화 ─────────

/** v1.<iv>.<tag>.<암호문> (base64url). aad 로 access/refresh 를 서로 바꿔 끼울 수 없게 한다 */
export function sealToken(key: Buffer, plain: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function openToken(key: Buffer, sealed: string, aad: string): string | null {
  const [v, iv, tag, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || ct === undefined) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    d.setAAD(Buffer.from(aad, "utf8"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ───────── 문구 ─────────

const KIND_TITLE: Record<CustomerEventKind, string> = {
  submitted: "새 신청",
  changed: "신청 변경",
  cancelled: "신청 취소",
  cancel_requested: "취소 요청",
  cancel_withdrawn: "취소 요청 철회",
  estimate_agreed: "견적 동의",
  inquiry: "견적 문의",
  date_confirmed: "배송일 확정",
  date_declined: "배송일 거절 (다른 날 요청)",
  rental_end_chosen: "렌탈 종료 선택",
  human_requested: "상담원 요청",
};

const VIA_LABEL = { web: "", link: " (보기 링크)", kakao: " (카카오톡)" } as const;

const chars = (t: string) => Array.from(t);
const clip = (t: string, n: number) => (chars(t).length <= n ? t : `${chars(t).slice(0, n - 1).join("")}…`);
const oneLine = (t: string) => t.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();

/** 묶인 소식 (같은 신청·같은 종류) */
export type Batch = { event: CustomerEvent; count: number; fields: Set<string> };

/** 보낼 글. 바뀐 칸은 이름만 (값은 넣지 않는다). 문의·상담원 요청의 말은 앞 60자까지. 카카오 사용자 id 는 넣지 않는다 */
export function formatNotice(b: Batch): string {
  const e = b.event;
  const parts = [`[클린케어] ${KIND_TITLE[e.kind]}${e.via ? VIA_LABEL[e.via] : ""}${b.count > 1 ? ` ×${b.count}` : ""}`];
  if (e.refNo) parts.push(`접수번호 ${e.refNo}`);
  const name = clip(oneLine(e.name ?? ""), 20);
  if (name) parts.push(`${name}님`);
  if (e.kind === "changed") {
    const labels = [...b.fields].filter((k) => k !== "addonPricing").map((k) => FIELD_LABELS[k as keyof typeof FIELD_LABELS] ?? "기타");
    const uniq = [...new Set(labels)];
    if (uniq.length > 0) parts.push(`변경: ${uniq.join(", ")}`);
  }
  if (e.kind === "human_requested" && !e.applicationId) parts.push("신청 없음");
  if ((e.kind === "inquiry" || e.kind === "human_requested") && e.text) parts.push(`"${clip(oneLine(e.text), INQUIRY_CHARS)}"`);
  return clip(parts.join(" · "), TEXT_MAX);
}

// ───────── 상태 ─────────

/** 부르는 이름: 한 줄로, 앞뒤 공백 없이 1~20자. 아니면 null */
export function normalizeLabel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = oneLine(raw);
  const n = chars(t).length;
  return n >= 1 && n <= LABEL_MAX ? t : null;
}

export type RecipientStatus = {
  id: number;
  label: string;
  connected: boolean;
  needsReconnect: boolean;
  connectedAt: Date | null;
  refreshExpiresAt: Date | null;
  lastSendAt: Date | null;
  lastSendOk: boolean | null;
  lastSendCode: string | null;
};

export type InviteStatus = { id: number; label: string; createdAt: Date; expiresAt: Date };

export type NotifyStatus = {
  configured: boolean;
  recipients: RecipientStatus[];
  /** 아직 쓰지 않았고 기한이 남은 초대 (링크 자체는 다시 보이지 않는다: 해시만 있다) */
  openInvites: InviteStatus[];
};

type Row = {
  id: number;
  label: string;
  access_token_enc: string | null;
  access_expires_at: Date | null;
  refresh_token_enc: string;
  refresh_expires_at: Date;
  connected_at: Date | null;
  needs_reconnect: boolean;
  last_send_at: Date | null;
  last_send_ok: boolean | null;
  last_send_code: string | null;
};

type TokenJson = {
  access_token?: unknown;
  expires_in?: unknown;
  refresh_token?: unknown;
  refresh_token_expires_in?: unknown;
  scope?: unknown;
};

/** refreshEnc = 그 access 를 받은 때의 refresh (봉한 값). 카카오가 토큰을 거절하면 이것으로 "다시 연결" 을 건다 */
type Access = { ok: true; token: string; refreshEnc: string } | { ok: false; code: string };
export type SendResult = { ok: true } | { ok: false; code: string };
export type RecipientSendResult = { id: number; label: string; result: SendResult };

/** 연결의 길. admin = 관리 화면 (Redirect URI 는 관리 쪽), invite = 초대 링크 (공개 쪽) */
export type ConnectVia = "admin" | "invite";
export type ConnectResult = { ok: true; url: string } | { ok: false; code: string };
export type InviteResult = { ok: true; url: string; expiresAt: Date } | { ok: false; code: string };
export type FinishResult = { ok: true; recipientId: number } | { ok: false; code: string };

export type NotifierDeps = {
  db: Db;
  config: KakaoNotifyConfig | null;
  fetch?: typeof fetch;
  now?: () => Date;
  log?: (line: string) => void;
  /** 묶는 시간 (기본 1분). 0 이면 바로 보낸다 */
  coalesceMs?: number;
};

const isPosInt = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;
const isId = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const inviteHash = (t: string) => hashToken(`kakao-notify-invite:${t}`);
const stateHash = (s: string) => hashToken(`kakao-notify:${s}`);

/** 쿠키의 state 와 주소의 state 가 같은가 (길이가 다르면 아니다) */
export function sameState(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

const ROW_COLS = `id, label, access_token_enc, access_expires_at, refresh_token_enc, refresh_expires_at, connected_at, needs_reconnect,
  last_send_at, last_send_ok, last_send_code`;

export class KakaoNotifier {
  private readonly db: Db;
  readonly config: KakaoNotifyConfig | null;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;
  private readonly log: (line: string) => void;
  private readonly coalesceMs: number;
  private readonly pending = new Map<string, Batch & { timer: ReturnType<typeof setTimeout> | null }>();
  /** 사람마다 refresh 는 한 번에 하나 */
  private readonly refreshing = new Map<number, Promise<Access>>();
  private inflight = new Set<Promise<unknown>>();

  constructor(deps: NotifierDeps) {
    this.db = deps.db;
    this.config = deps.config;
    this.fetchFn = deps.fetch ?? fetch;
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? ((line) => console.log(line));
    this.coalesceMs = deps.coalesceMs ?? COALESCE_MS;
  }

  // ───── 고객의 소식 → 묶어서 보낸다 ─────

  /** ApplicationService.onCustomerEvent 에 단다. 던지지 않는다 */
  notify(e: CustomerEvent): void {
    if (!this.config) return;
    const key = `${e.applicationId || `kakao:${e.groupKey ?? ""}`}:${e.kind}`;
    const hit = this.pending.get(key);
    if (hit) {
      hit.count += 1;
      for (const f of e.fields ?? []) hit.fields.add(f);
      return;
    }
    const batch = { event: e, count: 1, fields: new Set<string>(e.fields ?? []), timer: null as ReturnType<typeof setTimeout> | null };
    this.pending.set(key, batch);
    if (this.coalesceMs <= 0) {
      this.flush(key);
      return;
    }
    batch.timer = setTimeout(() => this.flush(key), this.coalesceMs);
    batch.timer.unref?.();
  }

  /** 기다리는 소식을 지금 모두 보내고, 보내는 중인 것까지 끝나기를 기다린다 (시험·종료용) */
  async flushAll(): Promise<void> {
    for (const key of [...this.pending.keys()]) this.flush(key);
    while (this.inflight.size > 0) await Promise.allSettled([...this.inflight]);
  }

  private flush(key: string): void {
    const b = this.pending.get(key);
    if (!b) return;
    this.pending.delete(key);
    if (b.timer) clearTimeout(b.timer);
    const p = this.deliver(b).finally(() => this.inflight.delete(p));
    this.inflight.add(p);
  }

  private async deliver(b: Batch): Promise<void> {
    try {
      const base = `${this.config!.adminBase}/admin`;
      const link = b.event.applicationId ? `${base}/${encodeURIComponent(b.event.applicationId)}` : base;
      const results = await this.sendAll(formatNotice(b), link);
      if (results.length === 0) this.log(`kakao-notify: send failed kind=${b.event.kind} code=not_connected`);
      // 사람은 번호로만 (부르는 이름·토큰은 로그에 넣지 않는다)
      for (const r of results) if (!r.result.ok) this.log(`kakao-notify: send failed kind=${b.event.kind} recipient=${r.id} code=${r.result.code}`);
    } catch {
      this.log(`kakao-notify: send failed kind=${b.event.kind} code=internal`);
    }
  }

  // ───── 보내기 ─────

  private testText = "[클린케어] 테스트 알림입니다. 고객이 신청을 움직이면 여기로 알려 드립니다.";

  /** 한 사람에게 테스트 한 통 */
  async sendTest(recipientId: number): Promise<SendResult> {
    if (!this.config) return { ok: false, code: "not_configured" };
    if (!isId(recipientId)) return { ok: false, code: "not_connected" };
    return this.sendTo(recipientId, this.testText, `${this.config.adminBase}/admin`);
  }

  /** 모두에게 테스트 한 통 */
  async sendTestAll(): Promise<RecipientSendResult[]> {
    if (!this.config) return [];
    return this.sendAll(this.testText, `${this.config.adminBase}/admin`);
  }

  /** 이어진 모두에게. 한 사람의 실패(던짐 포함)가 다른 사람을 막지 않는다 */
  async sendAll(text: string, link: string): Promise<RecipientSendResult[]> {
    if (!this.config) return [];
    const people = await this.db.query<{ id: number; label: string }>("select id, label from kakao_notify_recipients order by id");
    return Promise.all(
      people.map(async (p) => {
        let result: SendResult;
        try {
          result = await this.sendTo(p.id, text, link);
        } catch {
          result = { ok: false, code: "internal" };
        }
        return { id: p.id, label: p.label, result };
      }),
    );
  }

  /** 나에게 보내기 한 통 (그 사람에게). access 가 거절되면(401) 한 번만 다시 받아 다시 보낸다. 결과는 그 사람의 상태에 남긴다 */
  async sendTo(id: number, text: string, link: string): Promise<SendResult> {
    const r = await this.sendOnce(id, text, link);
    if (r.ok || r.code !== "not_connected") await this.recordSend(id, r);
    return r;
  }

  private async sendOnce(id: number, text: string, link: string): Promise<SendResult> {
    if (!this.config) return { ok: false, code: "not_configured" };
    let access = await this.accessToken(id, false);
    if (!access.ok) return access;
    let status = await this.postMemo(access.token, text, link);
    if (status === 401) {
      access = await this.accessToken(id, true);
      if (!access.ok) return access;
      status = await this.postMemo(access.token, text, link);
    }
    if (status === 200) return { ok: true };
    // refresh 한 뒤에도 401 (토큰이 무효) · 403 (talk_message 동의를 거둠 등) → 다시 연결할 때까지 보내지 않는다
    if (status === 401 || status === 403) {
      await this.markReconnect(id, access.refreshEnc);
      return { ok: false, code: "reconnect_needed" };
    }
    return { ok: false, code: status === 0 ? "network" : `http_${status}` };
  }

  private async postMemo(token: string, text: string, link: string): Promise<number> {
    const template = {
      object_type: "text",
      text,
      link: { web_url: link, mobile_web_url: link },
      button_title: "관리 화면에서 보기",
    };
    try {
      const res = await this.fetchFn(KAKAO_MEMO_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded;charset=utf-8" },
        body: new URLSearchParams({ template_object: JSON.stringify(template) }).toString(),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      return res.status;
    } catch {
      return 0;
    }
  }

  private async recordSend(id: number, r: SendResult): Promise<void> {
    await this.db
      .query("update kakao_notify_recipients set last_send_at = $2, last_send_ok = $3, last_send_code = $4 where id = $1", [
        id,
        this.now(),
        r.ok,
        r.ok ? null : r.code,
      ])
      .catch(() => undefined);
  }

  // ───── 토큰 ─────

  private async row(id: number): Promise<Row | null> {
    const [r] = await this.db.query<Row>(`select ${ROW_COLS} from kakao_notify_recipients where id = $1`, [id]);
    return r ?? null;
  }

  /**
   * 읽은 때의 refresh(봉한 값)가 아직 그대로일 때만 "다시 연결" 로 둔다.
   * refresh 가 도는 사이에 [연결 끊기]·[다시 연결] 을 하면, 낡은 refresh 의 결과로 새 연결을 덮지 않는다.
   */
  private async markReconnect(id: number, refreshEnc: string): Promise<void> {
    await this.db.query(
      "update kakao_notify_recipients set needs_reconnect = true, access_token_enc = null, access_expires_at = null where id = $1 and refresh_token_enc = $2",
      [id, refreshEnc],
    );
  }

  /** 쓸 수 있는 access. force = 카카오가 401 을 돌려줬으니 refresh 로 다시 받는다 */
  private async accessToken(id: number, force: boolean): Promise<Access> {
    const cfg = this.config!;
    const r = await this.row(id);
    if (!r) return { ok: false, code: "not_connected" };
    if (r.needs_reconnect) return { ok: false, code: "reconnect_needed" };
    const now = this.now().getTime();
    if (!force && r.access_token_enc && r.access_expires_at && new Date(r.access_expires_at).getTime() - ACCESS_SKEW_MS > now) {
      const t = openToken(cfg.tokenKey, r.access_token_enc, "kakao-notify:access");
      if (t) return { ok: true, token: t, refreshEnc: r.refresh_token_enc };
    }
    // 같은 프로세스 안에서 한 사람의 refresh 는 한 번에 하나 (refresh 토큰이 바뀌는 때에 서로 덮지 않게)
    let p = this.refreshing.get(id);
    if (!p) {
      p = this.refresh(r).finally(() => this.refreshing.delete(id));
      this.refreshing.set(id, p);
    }
    return p;
  }

  private async refresh(r: Row): Promise<Access> {
    const cfg = this.config!;
    const now = this.now();
    const refreshEnc = r.refresh_token_enc;
    if (!r.refresh_expires_at || new Date(r.refresh_expires_at).getTime() <= now.getTime()) {
      await this.markReconnect(r.id, refreshEnc);
      return { ok: false, code: "reconnect_needed" };
    }
    const refreshToken = openToken(cfg.tokenKey, refreshEnc, "kakao-notify:refresh");
    if (!refreshToken) {
      // 키가 바뀌었거나 값이 망가짐 → 다시 연결
      await this.markReconnect(r.id, refreshEnc);
      return { ok: false, code: "reconnect_needed" };
    }
    const body = new URLSearchParams({ grant_type: "refresh_token", client_id: cfg.restApiKey, refresh_token: refreshToken });
    if (cfg.clientSecret) body.set("client_secret", cfg.clientSecret);
    const res = await this.tokenRequest(body);
    if (!res.ok) {
      // 400/401 = refresh 가 끝났거나 연결이 끊김 (KOE322 등). 그 밖(5xx·네트워크)은 다음에 다시 해 본다
      if (res.status === 400 || res.status === 401) {
        await this.markReconnect(r.id, refreshEnc);
        return { ok: false, code: "reconnect_needed" };
      }
      return { ok: false, code: res.status === 0 ? "refresh_network" : `refresh_http_${res.status}` };
    }
    const j = res.json;
    if (typeof j.access_token !== "string" || !isPosInt(j.expires_in)) return { ok: false, code: "refresh_bad_response" };
    const accessExp = new Date(now.getTime() + j.expires_in * 1000);
    // 읽은 때의 refresh 가 그대로일 때만 쓴다 (사이에 끊기·다시 연결이 있었으면 새 토큰은 버린다)
    let saved: unknown[];
    let newRefreshEnc: string | null = null;
    if (typeof j.refresh_token === "string" && isPosInt(j.refresh_token_expires_in)) {
      // 남은 기간이 1개월 미만이면 카카오가 새 refresh 를 준다 → 그것으로 바꿔 둔다
      newRefreshEnc = sealToken(cfg.tokenKey, j.refresh_token, "kakao-notify:refresh");
      saved = await this.db.query(
        `update kakao_notify_recipients set access_token_enc = $1, access_expires_at = $2, refresh_token_enc = $3, refresh_expires_at = $4
         where id = $5 and refresh_token_enc = $6 returning id`,
        [
          sealToken(cfg.tokenKey, j.access_token, "kakao-notify:access"),
          accessExp,
          newRefreshEnc,
          new Date(now.getTime() + j.refresh_token_expires_in * 1000),
          r.id,
          refreshEnc,
        ],
      );
    } else {
      saved = await this.db.query(
        "update kakao_notify_recipients set access_token_enc = $1, access_expires_at = $2 where id = $3 and refresh_token_enc = $4 returning id",
        [sealToken(cfg.tokenKey, j.access_token, "kakao-notify:access"), accessExp, r.id, refreshEnc],
      );
    }
    if (saved.length === 0) return { ok: false, code: "connection_changed" };
    return { ok: true, token: j.access_token, refreshEnc: newRefreshEnc ?? refreshEnc };
  }

  private async tokenRequest(body: URLSearchParams): Promise<{ ok: true; json: TokenJson } | { ok: false; status: number }> {
    try {
      const res = await this.fetchFn(KAKAO_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded;charset=utf-8" },
        body: body.toString(),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status !== 200) return { ok: false, status: res.status };
      const json = (await res.json().catch(() => null)) as TokenJson | null;
      return json && typeof json === "object" ? { ok: true, json } : { ok: false, status: 502 };
    } catch {
      return { ok: false, status: 0 };
    }
  }

  private async logout(accessToken: string): Promise<void> {
    await this.fetchFn(KAKAO_LOGOUT_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }).catch(() => undefined);
  }

  // ───── 연결 ─────

  private async recipientCount(db: Db = this.db): Promise<number> {
    const [c] = await db.query<{ n: number }>("select count(*)::int as n from kakao_notify_recipients");
    return c?.n ?? 0;
  }

  /** state 를 만들어 해시만 둔다 (10분, 한 번만). 어느 길·어느 사람·어느 초대의 것인지 함께 */
  private async newState(fields: { via: ConnectVia; recipientId?: number | null; inviteId?: number | null; label?: string | null }): Promise<string> {
    const state = newToken();
    const now = this.now();
    await this.db.query("delete from kakao_notify_oauth_states where expires_at < $1", [now]);
    await this.db.query(
      "insert into kakao_notify_oauth_states (state_hash, expires_at, via, recipient_id, invite_id, label) values ($1, $2, $3, $4, $5, $6)",
      [stateHash(state), new Date(now.getTime() + STATE_TTL_MS), fields.via, fields.recipientId ?? null, fields.inviteId ?? null, fields.label ?? null],
    );
    return state;
  }

  private authorizeUrl(state: string, redirectUri: string): string {
    const q = new URLSearchParams({ client_id: this.config!.restApiKey, redirect_uri: redirectUri, response_type: "code", scope: NOTIFY_SCOPE, state });
    return `${KAKAO_AUTH_URL}?${q.toString()}`;
  }

  /**
   * 관리 화면에서 연결: 새 사람(label) 또는 이미 있는 사람의 다시 연결(recipientId).
   * 카카오 로그인으로 보낼 주소를 돌려준다. 그 브라우저에서 로그인한 카카오 계정이 그 사람이 된다.
   */
  async startConnect(opts: { label?: unknown; recipientId?: unknown } = {}): Promise<ConnectResult> {
    const cfg = this.config;
    if (!cfg) return { ok: false, code: "not_configured" };
    if (opts.recipientId !== undefined) {
      if (!isId(opts.recipientId) || !(await this.row(opts.recipientId))) return { ok: false, code: "recipient_gone" };
      const state = await this.newState({ via: "admin", recipientId: opts.recipientId });
      return { ok: true, url: this.authorizeUrl(state, cfg.redirectUri) };
    }
    const label = normalizeLabel(opts.label);
    if (!label) return { ok: false, code: "bad_label" };
    if ((await this.recipientCount()) >= MAX_RECIPIENTS) return { ok: false, code: "too_many" };
    const state = await this.newState({ via: "admin", label });
    return { ok: true, url: this.authorizeUrl(state, cfg.redirectUri) };
  }

  /** 초대 링크를 만든다. 링크(토큰)는 여기서 한 번만 돌려주고, DB 에는 해시만 둔다 */
  async createInvite(rawLabel: unknown): Promise<InviteResult> {
    const cfg = this.config;
    if (!cfg) return { ok: false, code: "not_configured" };
    const label = normalizeLabel(rawLabel);
    if (!label) return { ok: false, code: "bad_label" };
    const now = this.now();
    if ((await this.recipientCount()) >= MAX_RECIPIENTS) return { ok: false, code: "too_many" };
    const [open] = await this.db.query<{ n: number }>(
      "select count(*)::int as n from kakao_notify_invites where used_at is null and revoked_at is null and expires_at > $1",
      [now],
    );
    if ((open?.n ?? 0) >= MAX_OPEN_INVITES) return { ok: false, code: "too_many_invites" };
    const token = newToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    await this.db.query("insert into kakao_notify_invites (token_hash, label, created_at, expires_at) values ($1, $2, $3, $4)", [
      inviteHash(token),
      label,
      now,
      expiresAt,
    ]);
    return { ok: true, url: `${cfg.publicBase}${PUBLIC_JOIN_PATH}?t=${token}`, expiresAt };
  }

  /** 아직 쓰지 않은 초대를 거둔다 */
  async revokeInvite(id: unknown): Promise<boolean> {
    if (!isId(id)) return false;
    const r = await this.db.query("update kakao_notify_invites set revoked_at = $2 where id = $1 and used_at is null and revoked_at is null returning id", [
      id,
      this.now(),
    ]);
    return r.length > 0;
  }

  /** 쓸 수 있는 초대인가 (쓰지 않음·거두지 않음·기한 안). 쓰지는 않는다 (링크 미리보기가 열어도 그대로) */
  async checkInvite(token: unknown): Promise<{ id: number } | null> {
    if (!this.config || !looksLikeToken(token)) return null;
    const [r] = await this.db.query<{ id: number }>(
      "select id from kakao_notify_invites where token_hash = $1 and used_at is null and revoked_at is null and expires_at > $2",
      [inviteHash(token), this.now()],
    );
    return r ?? null;
  }

  /**
   * 초대 링크의 [카카오로 연결하기]: 카카오 로그인으로 보낼 주소와 state. state 는 브라우저의 쿠키에도 둔다 (콜백에서 같아야 한다).
   * 초대는 여기서 쓰지 않는다 (콜백에서 토큰을 받은 때에 한 번만).
   */
  async startInvite(token: unknown): Promise<{ ok: true; url: string; state: string } | { ok: false; code: string }> {
    const cfg = this.config;
    if (!cfg) return { ok: false, code: "not_configured" };
    const inv = await this.checkInvite(token);
    if (!inv) return { ok: false, code: "bad_invite" };
    const state = await this.newState({ via: "invite", inviteId: inv.id });
    return { ok: true, url: this.authorizeUrl(state, cfg.publicRedirectUri), state };
  }

  /**
   * 콜백: state 를 한 번만 쓰고, code 를 토큰으로 바꿔 암호화해 둔다. 결과는 코드만 (토큰·사용자 정보는 돌려주지 않는다).
   * via 는 콜백이 있는 곳 (관리/공개). state 를 만든 길과 다르면 받지 않는다.
   * invite 는 cookieState (그 브라우저에서 초대 링크를 연 증거)가 주소의 state 와 같아야 한다. 같지 않으면 state 를 쓰지 않는다.
   */
  async finishConnect(via: ConnectVia, code: unknown, state: unknown, cookieState?: unknown): Promise<FinishResult> {
    const cfg = this.config;
    if (!cfg) return { ok: false, code: "not_configured" };
    if (!looksLikeToken(state)) return { ok: false, code: "bad_state" };
    if (via === "invite" && !sameState(cookieState, state)) return { ok: false, code: "bad_state" };
    const now = this.now();
    const [hit] = await this.db.query<{ expires_at: Date; via: string | null; recipient_id: number | null; invite_id: number | null; label: string | null }>(
      "delete from kakao_notify_oauth_states where state_hash = $1 returning expires_at, via, recipient_id, invite_id, label",
      [stateHash(state)],
    );
    if (!hit || new Date(hit.expires_at).getTime() <= now.getTime()) return { ok: false, code: "bad_state" };
    if ((hit.via ?? "admin") !== via) return { ok: false, code: "bad_state" };
    if (via === "invite" && !isId(hit.invite_id)) return { ok: false, code: "bad_state" };
    if (typeof code !== "string" || !/^[A-Za-z0-9_-]{1,512}$/.test(code)) return { ok: false, code: "bad_code" };
    // 초대가 아직 쓸 수 있는지 먼저 본다 (토큰을 받기 전에. 마지막의 한 번만 쓰기는 아래 트랜잭션에서)
    if (via === "invite") {
      const [ok] = await this.db.query("select id from kakao_notify_invites where id = $1 and used_at is null and revoked_at is null and expires_at > $2", [
        hit.invite_id,
        now,
      ]);
      if (!ok) return { ok: false, code: "bad_invite" };
    }
    const redirectUri = via === "invite" ? cfg.publicRedirectUri : cfg.redirectUri;
    const body = new URLSearchParams({ grant_type: "authorization_code", client_id: cfg.restApiKey, redirect_uri: redirectUri, code });
    if (cfg.clientSecret) body.set("client_secret", cfg.clientSecret);
    const res = await this.tokenRequest(body);
    if (!res.ok) return { ok: false, code: res.status === 0 ? "token_network" : `token_http_${res.status}` };
    const j = res.json;
    if (typeof j.access_token !== "string" || !isPosInt(j.expires_in) || typeof j.refresh_token !== "string" || !isPosInt(j.refresh_token_expires_in)) {
      return { ok: false, code: "token_bad_response" };
    }
    const scopes = typeof j.scope === "string" ? j.scope.split(/\s+/) : [];
    if (!scopes.includes(NOTIFY_SCOPE)) {
      await this.logout(j.access_token);
      return { ok: false, code: "scope_missing" };
    }
    const tokens = [
      sealToken(cfg.tokenKey, j.access_token, "kakao-notify:access"),
      new Date(now.getTime() + j.expires_in * 1000),
      sealToken(cfg.tokenKey, j.refresh_token, "kakao-notify:refresh"),
      new Date(now.getTime() + j.refresh_token_expires_in * 1000),
      now,
    ];
    const insert = async (tx: Db, label: string): Promise<number> => {
      const [r] = await tx.query<{ id: number }>(
        `insert into kakao_notify_recipients (label, access_token_enc, access_expires_at, refresh_token_enc, refresh_expires_at, connected_at, needs_reconnect)
         values ($1, $2, $3, $4, $5, $6, false) returning id`,
        [label, ...tokens],
      );
      return r.id;
    };
    const out = await this.db.transaction(async (tx): Promise<FinishResult> => {
      if (via === "invite") {
        // 한 번만: 쓰지 않은·거두지 않은·기한 안의 것만 쓴다
        const [inv] = await tx.query<{ label: string }>(
          "update kakao_notify_invites set used_at = $2 where id = $1 and used_at is null and revoked_at is null and expires_at > $2 returning label",
          [hit.invite_id, now],
        );
        if (!inv) return { ok: false, code: "bad_invite" };
        if ((await this.recipientCount(tx)) >= MAX_RECIPIENTS) return { ok: false, code: "too_many" };
        const id = await insert(tx, inv.label);
        await tx.query("update kakao_notify_invites set recipient_id = $2 where id = $1", [hit.invite_id, id]);
        return { ok: true, recipientId: id };
      }
      if (isId(hit.recipient_id)) {
        const [r] = await tx.query<{ id: number }>(
          `update kakao_notify_recipients set access_token_enc = $2, access_expires_at = $3, refresh_token_enc = $4, refresh_expires_at = $5,
             connected_at = $6, needs_reconnect = false where id = $1 returning id`,
          [hit.recipient_id, ...tokens],
        );
        return r ? { ok: true, recipientId: r.id } : { ok: false, code: "recipient_gone" };
      }
      if ((await this.recipientCount(tx)) >= MAX_RECIPIENTS) return { ok: false, code: "too_many" };
      // 예전 판에서 만든 state (label 없음) 는 대표의 연결
      return { ok: true, recipientId: await insert(tx, normalizeLabel(hit.label) ?? "대표") };
    });
    // 저장하지 못한 토큰은 카카오 쪽에서도 끝낸다
    if (!out.ok) await this.logout(j.access_token);
    return out;
  }

  /** 연결 끊기: 카카오에 로그아웃(토큰 만료)을 알리고(실패해도 진행) 그 사람의 줄을 지운다 */
  async disconnect(id: unknown): Promise<boolean> {
    if (!isId(id)) return false;
    const r = await this.row(id);
    if (!r) return false;
    if (this.config && r.access_token_enc) {
      const t = openToken(this.config.tokenKey, r.access_token_enc, "kakao-notify:access");
      if (t) await this.logout(t);
    }
    await this.db.query("delete from kakao_notify_recipients where id = $1", [id]);
    await this.db.query("delete from kakao_notify_oauth_states where recipient_id = $1", [id]);
    return true;
  }

  async status(): Promise<NotifyStatus> {
    const now = this.now();
    const rows = await this.db.query<Row>(`select ${ROW_COLS} from kakao_notify_recipients order by id`);
    const recipients = rows.map((r): RecipientStatus => {
      const connected = !r.needs_reconnect && new Date(r.refresh_expires_at).getTime() > now.getTime();
      return {
        id: r.id,
        label: r.label,
        connected,
        needsReconnect: !connected,
        connectedAt: r.connected_at ?? null,
        refreshExpiresAt: r.refresh_expires_at ?? null,
        lastSendAt: r.last_send_at ?? null,
        lastSendOk: r.last_send_ok ?? null,
        lastSendCode: r.last_send_code ?? null,
      };
    });
    const invites = await this.db.query<{ id: number; label: string; created_at: Date; expires_at: Date }>(
      "select id, label, created_at, expires_at from kakao_notify_invites where used_at is null and revoked_at is null and expires_at > $1 order by id",
      [now],
    );
    return {
      configured: this.config !== null,
      recipients,
      openInvites: invites.map((i) => ({ id: i.id, label: i.label, createdAt: i.created_at, expiresAt: i.expires_at })),
    };
  }
}
