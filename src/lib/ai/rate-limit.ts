/**
 * 메모리 안의 간단한 횟수 제한 (창 windowMs 안에 max 번).
 * 앱이 한 프로세스뿐이라 메모리로 충분하다. 다시 시작하면 지워진다 (받아들인 비용).
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    readonly max: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 10_000,
  ) {}

  get size() {
    return this.hits.size;
  }

  /** 세지 않고 보기만: 지금 막혀 있는가 */
  blocked(key: string): boolean {
    const t = this.now();
    return (this.hits.get(key) ?? []).filter((x) => x > t - this.windowMs).length >= this.max;
  }

  take(key: string): { ok: true } | { ok: false; retryAfterMs: number } {
    const t = this.now();
    const list = (this.hits.get(key) ?? []).filter((x) => x > t - this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return { ok: false, retryAfterMs: list[0] + this.windowMs - t };
    }
    list.push(t);
    this.hits.delete(key); // 맨 뒤로 (Map 은 넣은 순서)
    this.hits.set(key, list);
    while (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value as string;
      this.hits.delete(oldest);
    }
    return { ok: true };
  }
}
