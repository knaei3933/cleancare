import { stripControl } from "./text";
import { normalizePostalCode } from "./validation";

/**
 * 우편번호 → 주소 (도도부현·시구정촌·동네까지). 번지·건물은 고객이 손으로 적는다.
 *
 * - 기본: zipcloud (일본 우편의 데이터를 쓰는 무료 API) 를 **서버에서** 부른다.
 *   고객의 브라우저는 우리 서버에만 묻는다 (고객의 IP·다른 입력값은 밖으로 나가지 않는다). 밖으로 보내는 것은 숫자 7자리뿐.
 * - 실패(못 찾음·느림·오류)해도 신청은 막지 않는다. 고객이 주소를 직접 적는다.
 * - POSTAL_PROVIDER=fake : 밖에 묻지 않는 시험용 (e2e·개발). off : 찾지 않음 (늘 "지금은 찾을 수 없음")
 */
export type PostalAddress = { prefecture: string; city: string; town: string };
export type PostalResult =
  | { ok: true; addresses: PostalAddress[] }
  | { ok: false; reason: "INVALID" | "NOT_FOUND" | "UNAVAILABLE" | "RATE_LIMITED" };

export interface PostalLookup {
  /** @param code "123-4567" 꼴 (normalizePostalCode 를 거친 것) */
  lookup(code: string): Promise<PostalResult>;
}

const FIELD_MAX = 60;
const MAX_RESULTS = 8;

function cleanPart(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = stripControl(v).trim();
  return s.length <= FIELD_MAX ? s : null;
}

/** zipcloud 의 응답 → 주소 목록 (모양이 다르면 null) */
export function parseZipcloud(body: unknown): PostalAddress[] | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { status?: unknown; results?: unknown };
  if (b.status !== 200) return null;
  if (b.results === null || b.results === undefined) return [];
  if (!Array.isArray(b.results)) return null;
  const out: PostalAddress[] = [];
  for (const r of b.results.slice(0, MAX_RESULTS)) {
    const x = (r ?? {}) as Record<string, unknown>;
    const prefecture = cleanPart(x.address1);
    const city = cleanPart(x.address2);
    const town = cleanPart(x.address3);
    if (!prefecture || city === null || town === null) return null;
    out.push({ prefecture, city, town });
  }
  return out;
}

type FetchLike = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class ZipcloudLookup implements PostalLookup {
  private readonly cache = new Map<string, { at: number; addresses: PostalAddress[] }>();

  constructor(
    private readonly opts: {
      fetch?: FetchLike;
      baseUrl?: string;
      timeoutMs?: number;
      cacheMs?: number;
      cacheMax?: number;
      now?: () => number;
    } = {},
  ) {}

  async lookup(code: string): Promise<PostalResult> {
    const norm = normalizePostalCode(code);
    if (!norm) return { ok: false, reason: "INVALID" };
    const digits = norm.replace("-", "");
    const now = (this.opts.now ?? Date.now)();
    const hit = this.cache.get(digits);
    if (hit && now - hit.at < (this.opts.cacheMs ?? 24 * 3600_000)) {
      return hit.addresses.length ? { ok: true, addresses: hit.addresses } : { ok: false, reason: "NOT_FOUND" };
    }
    const f = this.opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 4000);
    let addresses: PostalAddress[] | null;
    try {
      const base = this.opts.baseUrl ?? "https://zipcloud.ibsnet.co.jp/api/search";
      const res = await f(`${base}?zipcode=${digits}`, { signal: ctrl.signal, headers: { accept: "application/json" } });
      if (!res.ok) return { ok: false, reason: "UNAVAILABLE" };
      addresses = parseZipcloud(await res.json());
    } catch {
      return { ok: false, reason: "UNAVAILABLE" };
    } finally {
      clearTimeout(timer);
    }
    if (addresses === null) return { ok: false, reason: "UNAVAILABLE" };
    // 찾은 것·못 찾은 것 모두 잠시 기억 (같은 번호를 여러 번 밖에 묻지 않게). 오래된 것부터 버린다
    this.cache.set(digits, { at: now, addresses });
    const max = this.opts.cacheMax ?? 1000;
    while (this.cache.size > max) this.cache.delete(this.cache.keys().next().value!);
    return addresses.length ? { ok: true, addresses } : { ok: false, reason: "NOT_FOUND" };
  }
}

/** 시험용: 밖에 묻지 않는다. 999-9999 는 "지금 찾을 수 없음"(연결 실패)을 흉내 낸다 */
export class FakePostalLookup implements PostalLookup {
  static readonly TABLE: Record<string, PostalAddress[]> = {
    "5300001": [{ prefecture: "大阪府", city: "大阪市北区", town: "梅田" }],
    "1000001": [{ prefecture: "東京都", city: "千代田区", town: "千代田" }],
    "1600023": [{ prefecture: "東京都", city: "新宿区", town: "西新宿" }],
    "4520961": [
      { prefecture: "愛知県", city: "清須市", town: "春日" },
      { prefecture: "愛知県", city: "清須市", town: "春日夢の森" },
    ],
  };
  calls = 0;
  async lookup(code: string): Promise<PostalResult> {
    const norm = normalizePostalCode(code);
    if (!norm) return { ok: false, reason: "INVALID" };
    this.calls++;
    const digits = norm.replace("-", "");
    if (digits === "9999999") return { ok: false, reason: "UNAVAILABLE" };
    const hit = FakePostalLookup.TABLE[digits];
    return hit ? { ok: true, addresses: hit } : { ok: false, reason: "NOT_FOUND" };
  }
}

export class OffPostalLookup implements PostalLookup {
  async lookup(code: string): Promise<PostalResult> {
    return normalizePostalCode(code) ? { ok: false, reason: "UNAVAILABLE" } : { ok: false, reason: "INVALID" };
  }
}

/**
 * 같은 곳(IP)에서 짧은 시간에 너무 많이 묻지 못하게 (밖의 무료 API 를 우리 서버를 통해 두드리지 못하게).
 * 메모리에만 둔다 (프로세스를 다시 띄우면 비워진다). 곳은 해시가 아닌 그대로지만 저장·기록하지 않는다.
 */
export class PostalRateLimit {
  private readonly hits = new Map<string, number[]>();
  private total: number[] = [];
  constructor(
    private readonly perSource = 30,
    private readonly totalPerMinute = 300,
    private readonly windowMs = 10 * 60_000,
  ) {}

  allow(source: string, now = Date.now()): boolean {
    this.total = this.total.filter((t) => now - t < 60_000);
    if (this.total.length >= this.totalPerMinute) return false;
    const list = (this.hits.get(source) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.perSource) {
      this.hits.set(source, list);
      return false;
    }
    list.push(now);
    this.hits.set(source, list);
    this.total.push(now);
    if (this.hits.size > 5000) {
      for (const [k, v] of this.hits) if (v.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
    }
    return true;
  }
}

export function postalLookupFromEnv(env: Record<string, string | undefined>): PostalLookup {
  const p = (env.POSTAL_PROVIDER ?? "").trim() || "zipcloud";
  if (p === "zipcloud") return new ZipcloudLookup();
  if (p === "fake") return new FakePostalLookup();
  if (p === "off") return new OffPostalLookup();
  throw new Error("POSTAL_PROVIDER 는 zipcloud · fake · off 중 하나입니다");
}
