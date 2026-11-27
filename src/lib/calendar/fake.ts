import type { Db } from "../db";
import { CalendarUnavailableError, type CalendarEvent, type CalendarGateway } from "./types";

/** 테스트용 메모리 캘린더. failNext 로 실패를, holdNextUpsert 로 느린 응답을 흉내 낸다. */
export class FakeCalendar implements CalendarGateway {
  readonly events = new Map<string, CalendarEvent>();
  upsertCalls = 0;
  removeCalls = 0;
  /** 지금 진행 중인 호출 수와 그 최댓값 (같은 신청의 호출이 겹치는지 보려고) */
  inFlight = 0;
  maxInFlight = 0;
  failNext = false;
  private held: { started: () => void; gate: Promise<void> } | null = null;

  /** 다음 upsert 를 release() 할 때까지 멈춘다 (Google 왕복이 느린 상황). */
  holdNextUpsert(): { started: Promise<void>; release: () => void } {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const startedP = new Promise<void>((r) => (started = r));
    this.held = { started, gate };
    return { started: startedP, release };
  }

  private maybeFail() {
    if (this.failNext) {
      this.failNext = false;
      throw new CalendarUnavailableError("FAKE_FAILURE");
    }
  }

  private enter() {
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
  }

  async upsert(event: CalendarEvent) {
    this.maybeFail();
    this.upsertCalls++;
    this.enter();
    try {
      const snapshot = { ...event };
      const held = this.held;
      if (held) {
        this.held = null;
        held.started();
        await held.gate;
      }
      this.events.set(snapshot.key, snapshot);
    } finally {
      this.inFlight--;
    }
  }

  async remove(key: string) {
    this.maybeFail();
    this.removeCalls++;
    this.enter();
    try {
      await Promise.resolve();
      this.events.delete(key);
    } finally {
      this.inFlight--;
    }
  }
}

/** 로컬 실행용 가짜 캘린더. DB 표에 저장해서 /admin/calendar 화면에서 볼 수 있다. */
export class DevDbCalendar implements CalendarGateway {
  constructor(private readonly db: Db) {}

  async upsert(event: CalendarEvent) {
    await this.db.query(
      `insert into dev_calendar_events (key, payload, updated_at) values ($1, $2, now())
       on conflict (key) do update set payload = excluded.payload, updated_at = now()`,
      [event.key, JSON.stringify(event)],
    );
  }

  async remove(key: string) {
    await this.db.query("delete from dev_calendar_events where key = $1", [key]);
  }

  async list(): Promise<CalendarEvent[]> {
    const rows = await this.db.query<{ payload: CalendarEvent }>("select payload from dev_calendar_events");
    return rows.map((r) => r.payload).sort((a, b) => (a.date + (a.start ?? "")).localeCompare(b.date + (b.start ?? "")));
  }
}
