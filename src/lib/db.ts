import { PGlite } from "@electric-sql/pglite";

/** 앱이 쓰는 최소한의 DB 인터페이스. 지금은 PGlite(내장 Postgres), 나중에 `pg` Pool 로 바꿀 수 있다. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R>;
}

type PgLike = {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
};

function wrap(pg: PgLike & { transaction?: PGlite["transaction"] }): Db {
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (await pg.query<T>(sql, params)).rows;
    },
    async transaction<R>(fn: (tx: Db) => Promise<R>) {
      if (!pg.transaction) return fn(this);
      return pg.transaction((tx) => fn(wrap(tx as unknown as PgLike)));
    },
  };
}

export const SCHEMA = `
create table if not exists applications (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  status text not null check (status in ('pending', 'approved', 'cancelled')),
  change_requested boolean not null default false,
  version integer not null default 1,
  data jsonb not null,
  range_start date not null,
  range_end date not null,
  approved_delivery_date date,
  approved_time_slot text,
  discount_applied boolean,
  upgrade_applied boolean,
  admin_note text,
  approved_at timestamptz,
  cancelled_at timestamptz,
  admin_attention boolean not null default true,
  calendar_status text not null default 'none' check (calendar_status in ('none', 'synced', 'error')),
  calendar_error text,
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index if not exists applications_status_idx on applications (status, created_at desc);

create table if not exists application_history (
  id bigserial primary key,
  application_id uuid not null references applications (id) on delete cascade,
  at timestamptz not null,
  actor text not null check (actor in ('customer', 'admin', 'system')),
  action text not null,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists application_history_app_idx on application_history (application_id, id);

create table if not exists admin_sessions (
  token_hash text primary key,
  username text not null,
  created_at timestamptz not null,
  expires_at timestamptz not null
);

-- v2: 취소 요청·거절·캘린더 반영 버전·로그인 시도·신청 횟수 (기존 로컬 DB 도 그대로 올린다)
alter table applications add column if not exists cancel_requested boolean not null default false;
alter table applications add column if not exists cancel_requested_at timestamptz;
alter table applications add column if not exists reject_comment text;
alter table applications add column if not exists rejected_at timestamptz;
alter table applications add column if not exists calendar_version integer;
alter table applications drop constraint if exists applications_status_check;
alter table applications add constraint applications_status_check
  check (status in ('pending', 'approved', 'cancelled', 'rejected'));
alter table admin_sessions add column if not exists cred_fp text not null default '';

create table if not exists login_attempts (
  key text primary key,
  failures integer not null default 0,
  lock_count integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null
);

create table if not exists submit_events (
  id bigserial primary key,
  source_hash text not null,
  at timestamptz not null
);
create index if not exists submit_events_src_idx on submit_events (source_hash, at);

-- 개발용 가짜 캘린더 (실제 Google 에 연결하기 전 화면 확인용)
create table if not exists dev_calendar_events (
  key text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
`;

async function migrate(db: PGlite) {
  await db.exec(SCHEMA);
}

/** 테스트용: 메모리에만 있는 DB */
export async function createMemoryDb(): Promise<Db> {
  const pg = new PGlite();
  await migrate(pg);
  return wrap(pg);
}

/** 로컬 실행용: 폴더에 저장되는 DB */
export async function createFileDb(dir: string): Promise<Db> {
  const pg = new PGlite(dir);
  await migrate(pg);
  return wrap(pg);
}
