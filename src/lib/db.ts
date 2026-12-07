import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { seedPartnerAgencies } from "./partner-agencies";

/**
 * 앱이 쓰는 최소한의 DB 인터페이스.
 * - `DATABASE_URL` 이 있으면 Postgres (`pg` Pool)
 * - 없으면 PGlite (프로젝트 안에서 도는 Postgres, 기본)
 */
export interface Db {
  readonly kind: "pglite" | "postgres";
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** 안에서 다시 transaction 을 부르면 같은 트랜잭션을 그대로 쓴다 */
  transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R>;
  close(): Promise<void>;
  /** 여러 문장을 한 번에 (마이그레이션용) */
  exec(sql: string): Promise<void>;
}

type PgliteLike = {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<unknown>;
};

function wrapPglite(p: PgliteLike, root: PGlite | null): Db {
  const db: Db = {
    kind: "pglite",
    async query<T>(sql: string, params: unknown[] = []) {
      return (await p.query<T>(sql, params)).rows;
    },
    async transaction<R>(fn: (tx: Db) => Promise<R>) {
      if (!root) return fn(db);
      return root.transaction((tx) => fn(wrapPglite(tx as unknown as PgliteLike, null)));
    },
    async exec(sql: string) {
      await p.exec(sql);
    },
    async close() {
      if (root) await root.close();
    },
  };
  return db;
}

type PgQueryable = { query<T extends pg.QueryResultRow>(sql: string, params?: unknown[]): Promise<pg.QueryResult<T>> };

function wrapPg(q: PgQueryable, pool: pg.Pool | null): Db {
  const db: Db = {
    kind: "postgres",
    async query<T>(sql: string, params: unknown[] = []) {
      return (await q.query<T & pg.QueryResultRow>(sql, params)).rows as T[];
    },
    async transaction<R>(fn: (tx: Db) => Promise<R>) {
      if (!pool) return fn(db);
      const client = await pool.connect();
      try {
        await client.query("begin");
        const r = await fn(wrapPg(client, null));
        await client.query("commit");
        return r;
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    async exec(sql: string) {
      // 매개변수가 없으면 simple query 라서 여러 문장을 한 번에 보낼 수 있다
      await q.query(sql);
    },
    async close() {
      if (pool) await pool.end();
    },
  };
  return db;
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
  check (status in ('pending', 'approved', 'cancelled', 'rejected', 'completed')); -- completed: v8 (거래 완료). 다시 돌려도 v8 의 행이 걸리지 않게 여기에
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

-- REVIEW-nas R1: 아이디 전체의 실패 기록 (곳을 바꿔 가며 하는 시도를 아이디로 묶어 센다). 아이디는 해시로만.
create table if not exists login_account_failures (
  id bigserial primary key,
  key text not null,
  at timestamptz not null
);
create index if not exists login_account_failures_key_idx on login_account_failures (key, at);

-- v3: 동의를 둘로 나눔 (① 개인정보 수집·이용 ② Google 캘린더 기록). 동의한 문구의 판과 시각.
--     예전 신청(체크 하나였던 때)은 비어 있다.
alter table applications add column if not exists consent_privacy_version text;
alter table applications add column if not exists consent_privacy_at timestamptz;
alter table applications add column if not exists consent_calendar_version text;
alter table applications add column if not exists consent_calendar_at timestamptz;

-- v3: 보관 기간이 지나 지운 건수만 남긴다 (신청 id·개인정보는 남기지 않는다)
create table if not exists retention_purges (
  id bigserial primary key,
  at timestamptz not null,
  kind text not null check (kind in ('done', 'closed')),
  days integer not null,
  count integer not null
);

-- v4: 취소 수수료의 표시. 대표가 한 번 승인한 뒤(approved_at 있음)의 취소 요청에 true.
--     금액은 정하지 않는다 (대표가 따로 연락). 이 규칙 전에 들어온 요청은 false 그대로 둔다.
alter table applications add column if not exists cancel_fee boolean not null default false;

-- v5: 스프레드시트 동기화. 신청마다 "앱이 시트에 마지막으로 쓴 것" (고칠 수 있는 칸의 값·그때의 version·동기화 알림).
--     시트의 칸이 이것과 다르면 대표가 시트에서 고친 것으로 본다. 신청이 지워지면 함께 지운다.
create table if not exists sheet_sync_rows (
  application_id uuid primary key references applications (id) on delete cascade,
  version integer not null,
  cells jsonb not null,
  note text not null default '',
  updated_at timestamptz not null
);

-- v6: 신청서의 "이용 부동산" 드롭다운 목록 (대표가 관리 화면에서 더하고 지운다). 신청에는 이름을 그대로 저장한다.
create table if not exists real_estate_agencies (
  id bigserial primary key,
  name text not null unique check (char_length(name) between 1 and 100),
  sort_order integer not null default 0,
  created_at timestamptz not null
);

-- v7: 견적. 신청마다 하나 (대표가 고치면 version + 1, 고객의 동의는 그 version 에 한다).
--     stale = 고객이 신청 내용을 바꿔 대표가 견적을 다시 봐야 함. 금액은 엔·정수·0 이상 (lines 의 금액은 세금 별도).
--     estimate_required: 이 기능 뒤의 새 신청은 true (견적 동의 없이는 승인할 수 없다). 예전 신청은 false (전처럼 승인할 수 있다).
alter table applications add column if not exists estimate_required boolean not null default false;
create table if not exists application_estimates (
  application_id uuid primary key references applications (id) on delete cascade,
  version integer not null check (version >= 1),
  tier text not null,
  lines jsonb not null,
  tax_rate integer not null check (tax_rate between 0 and 100),
  subtotal integer not null check (subtotal >= 0),
  tax integer not null check (tax >= 0),
  total integer not null check (total >= 0),
  stale boolean not null default false,
  issued_at timestamptz not null,
  agreed_version integer,
  agreed_at timestamptz
);
-- 고객이 견적에 남긴 문의 (대표는 카카오톡으로 답한다). 신청이 지워지면 함께 지운다
create table if not exists estimate_inquiries (
  id bigserial primary key,
  application_id uuid not null references applications (id) on delete cascade,
  at timestamptz not null,
  estimate_version integer,
  message text not null check (char_length(message) between 1 and 1000)
);
create index if not exists estimate_inquiries_app_idx on estimate_inquiries (application_id, id);
-- 대표가 관리 화면에서 고치는 설정 (지금은 견적의 가격: key = 'prices')
create table if not exists app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null
);

-- v8 (feat/kakao-flow): 신청 번호·입금·납품·거래 완료·카카오 연결.
--   ref_no: 짧은 신청 번호 (CC + 6자, 비밀 아님. 입금자명·채팅에서 쓴다). 예전 신청은 시작할 때 채운다 (backfillRefNos)
--   payment_status: none(입금 흐름 전·예전 승인) / awaiting(입금 대기) / confirmed(입금 확인) / refund_pending / refunded
--   payment_amount = 승인할 때의 견적 합계, payment_due_date = 배송일 - N일. paid_* 는 대표가 '입금 확인'에서 넣는다
--   access_epoch: 카카오·안내 문구의 보기 링크(서명)를 한 번에 무효로 할 때 올린다 (링크 재발급)
alter table applications add column if not exists ref_no text;
create unique index if not exists applications_ref_no_idx on applications (ref_no);
alter table applications add column if not exists payment_status text not null default 'none';
alter table applications drop constraint if exists applications_payment_status_check;
alter table applications add constraint applications_payment_status_check
  check (payment_status in ('none', 'awaiting', 'confirmed', 'refund_pending', 'refunded'));
alter table applications add column if not exists payment_amount integer check (payment_amount >= 0);
alter table applications add column if not exists payment_due_date date;
alter table applications add column if not exists paid_amount integer check (paid_amount >= 0);
alter table applications add column if not exists paid_on date;
alter table applications add column if not exists paid_note text;
alter table applications add column if not exists payment_confirmed_at timestamptz;
alter table applications add column if not exists delivered_at timestamptz;
alter table applications add column if not exists completed_at timestamptz;
alter table applications add column if not exists cancel_fee_amount integer check (cancel_fee_amount >= 0);
alter table applications add column if not exists refund_amount integer check (refund_amount >= 0);
alter table applications add column if not exists refunded_at timestamptz;
alter table applications add column if not exists access_epoch integer not null default 1;

-- 카카오 사용자와 신청의 연결. user_hash = HMAC-SHA256(botUserKey, KAKAO_LINK_KEY) (원래 키는 저장하지 않는다).
-- 한 신청에 한 사용자, 한 사용자에 신청은 여럿 (가족 것 등). 신청이 지워지면 함께 지운다.
create table if not exists kakao_links (
  application_id uuid primary key references applications (id) on delete cascade,
  user_hash text not null,
  linked_at timestamptz not null,
  linked_via text not null check (linked_via in ('apply_link', 'link_code'))
);
create index if not exists kakao_links_user_idx on kakao_links (user_hash);
-- 한 번만 쓰는 코드. apply = 카카오의 '신청하기'가 낸 신청서 링크 (30분, user_hash 있음),
-- link = /my 가 낸 6자리 연결 코드 (10분, application_id 있음),
-- entry = 봇 버튼의 서명 자동연결 토큰 (30분, user_hash 있음). code_hash = sha256 (원문은 저장하지 않는다)
create table if not exists kakao_link_codes (
  code_hash text primary key,
  kind text not null check (kind in ('apply', 'link', 'entry')),
  user_hash text,
  application_id uuid references applications (id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists kakao_link_codes_exp_idx on kakao_link_codes (expires_at);

-- feat/kakao-autolink-5: 번호·연락처로 본인 확인한 브라우저에도 /my 를 기억하게 한다.
--   원래 #t= token 은 바꾸지 않는다. 이 표의 token 은 그 신청만의 별도 고객 token 이고,
--   원문은 cookie 로만 나가며 DB 에는 sha256 만 남는다. 신청마다 최신 하나만 유효하다.
create table if not exists customer_device_tokens (
  token_hash text primary key,
  application_id uuid not null references applications (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create unique index if not exists customer_device_tokens_application_uq on customer_device_tokens (application_id);
create index if not exists customer_device_tokens_exp_idx on customer_device_tokens (expires_at);

-- v12 (feat/kakao-autolink): 봄 버튼의 서명 자동연결 토큰. 이미 만든 표의 검사도 같은 이름으로 바꾼다.
alter table kakao_link_codes drop constraint if exists kakao_link_codes_kind_check;
alter table kakao_link_codes add constraint kakao_link_codes_kind_check
  check (kind in ('apply', 'link', 'entry'));
alter table kakao_links drop constraint if exists kakao_links_linked_via_check;
alter table kakao_links add constraint kakao_links_linked_via_check
  check (linked_via in ('apply_link', 'link_code', 'signed_entry', 'admin'));
-- ↑ SCHEMA 는 기동마다 다시 돈다. 여기서 'admin' 을 빼면 대표 연결 행이 있을 때 v13 에 닿기 전에 실패한다.

-- v9 (feat/confirm-flow): 배송일은 고객이 마지막으로 확정한다.
--   date_proposal: 대표가 고른 배송일 (고객 확정 전). {seq, deliveryDate, timeSlotId, discountApplied, upgradeApplied,
--     outsideCandidates, proposedAt, declined: null | {at, message}}. 고객이 확정하면 null 로 되돌리고 approved_* 에 옮긴다
--   proposal_seq: 제안의 번호 (대표가 날을 바꿀 때마다 +1. 고객은 본 번호로 확정한다 → 옛 화면의 확정을 막는다)
--   customer_confirmed_at: 고객이 확정한 시각 (예전에 대표가 승인만 한 신청은 null 이고 그대로 확정으로 본다)
--   confirm_terms_*: 고객이 확정할 때 동의한 취소·변경 조건의 판·시각·그 문구와 수수료 (그때의 것을 그대로 남긴다)
alter table applications add column if not exists date_proposal jsonb;
alter table applications add column if not exists proposal_seq integer not null default 0;
alter table applications add column if not exists customer_confirmed_at timestamptz;
alter table applications add column if not exists confirm_terms_version text;
alter table applications add column if not exists confirm_terms_at timestamptz;
alter table applications add column if not exists confirm_terms jsonb;
-- 대표가 관리 화면에서 넣은 회수일 (없으면 배송일 + 렌탈 기간의 어림)
alter table applications add column if not exists pickup_date date;

-- v10 (fix/partner-agents): 한 번만 넣는 처음 값의 표시 (key 가 있으면 다시 넣지 않는다). 첫 key: 제휴 부동산 7곳 (partner-agencies.ts)
create table if not exists app_seeds (
  key text primary key,
  applied_at timestamptz not null
);
-- v10: 제휴 부동산의 표시. true 인 부동산을 고른 신청은 견적 초안의 기본 요금이 제휴 (대표의 결정 2026-12-02).
--      대표가 /admin/agencies 에서 바꾼다. 처음 값: 7곳의 이름만 true (seedPartnerAgencies, 한 번), 다른 행은 false
alter table real_estate_agencies add column if not exists is_partner boolean not null default false;

-- 개발용 가짜 캘린더 (실제 Google 에 연결하기 전 화면 확인용)
create table if not exists dev_calendar_events (
  key text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

-- v11 (feat/admin-ux): 렌탈 종료 선택. 기존 행은 모두 null 이고 회수 어림은 pickup_date 가 그대로 계산한다.
--   end_choice: 고객이 고른 회수/연장/구매/운반 ({seq,status,choice,note,move,requestedAt,decidedAt,decisionNote}).
--     status = requested 면 대표 확인 전, approved/declined 면 대표가 정한 상태. declined 뒤에 고객이 다시 고를 수 있다.
--   end_contacted_at: 대표가 11개월 알림을 보냈다는 표시 (보낸 시각).
alter table applications add column if not exists end_choice jsonb;
alter table applications add column if not exists end_choice_seq integer not null default 0;
alter table applications add column if not exists end_contacted_at timestamptz;

-- feat/route-stage1: 配送ルート。既存の applications の行は変えず、当日運用だけを別の表に足す。
--   チームはこれから増えるので、ルートは「日付 × チーム」で 1 本。
create table if not exists delivery_teams (
  id uuid primary key default gen_random_uuid(),
  display_name text not null unique check (char_length(display_name) between 1 and 80),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists delivery_routes (
  id uuid primary key default gen_random_uuid(),
  route_date date not null,
  team_id uuid not null references delivery_teams (id) on delete restrict,
  status text not null default 'draft'
    check (status in ('draft', 'published', 'in_progress', 'completed', 'cancelled')),
  version integer not null default 1,
  travel_minutes integer not null default 30 check (travel_minutes between 0 and 240),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (route_date, team_id)
);
create index if not exists delivery_routes_date_idx on delivery_routes (route_date);

create table if not exists route_stops (
  id uuid primary key default gen_random_uuid(),
  route_id uuid not null references delivery_routes (id) on delete cascade,
  route_date date,
  application_id uuid not null references applications (id) on delete restrict,
  position integer not null check (position >= 1),
  status text not null default 'pending'
    check (status in ('pending', 'en_route', 'visited', 'skipped')),
  service_minutes integer not null default 60 check (service_minutes between 1 and 240),
  planned_window_start time,
  planned_window_end time,
  visited_at timestamptz,
  skip_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (route_id, application_id),
  constraint route_stops_position_unique unique (route_id, position) deferrable initially deferred
);
create index if not exists route_stops_application_idx on route_stops (application_id);

-- ドライバー用の当日リンク。元の token は返すだけで保存せず、sha256 のみ。
create table if not exists driver_route_links (
  id uuid primary key default gen_random_uuid(),
  route_id uuid not null references delivery_routes (id) on delete cascade,
  token_hash text not null unique,
  label text not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists driver_route_links_route_idx on driver_route_links (route_id);

-- 追加・削除・順番・ドライバーの状態変更の記録。
create table if not exists route_events (
  id bigserial primary key,
  route_id uuid not null references delivery_routes (id) on delete cascade,
  at timestamptz not null,
  actor text not null,
  action text not null,
  route_version integer not null,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists route_events_route_idx on route_events (route_id, id);

-- ルート保存で到着めやすが変わったお客だけに作る。自動送信はしない。
create table if not exists route_kakao_notices (
  id bigserial primary key,
  route_id uuid not null references delivery_routes (id) on delete cascade,
  route_stop_id uuid not null references route_stops (id) on delete cascade,
  planned_window_start time,
  planned_window_end time,
  status text not null default 'pending'
    check (status in ('pending', 'sent_manually', 'skipped')),
  updated_at timestamptz not null default now(),
  unique (route_stop_id)
);

-- review M1: 同じ日の同じ申込は、チームがちがっても 1 行だけ。
--   まえの版にあった行は route の日でうめてから、空を止め、2 行目を作らなくする。
alter table route_stops add column if not exists route_date date;
update route_stops s set route_date = r.route_date
  from delivery_routes r where r.id = s.route_id and s.route_date is null;
alter table route_stops alter column route_date set not null;
create unique index if not exists route_stops_application_date_uq on route_stops (application_id, route_date);

-- v13 (feat/kakao-autolink-2): 아직 연결되지 않은 최근 카카오 상담만 대표가 고를 수 있게 하는 표.
--   원래 botUserKey 는 저장하지 않고 HMAC user_hash 만 저장한다. 마지막 문도 원문 대신
--   연결 확인에 필요한 최소 모양(종류·마스크·글자 수)만 남긴다.
create table if not exists kakao_skill_sightings (
  user_hash text primary key,
  display_token text not null unique,
  last_message text not null,
  message_chars integer not null check (message_chars between 0 and 2000),
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null
);
create index if not exists kakao_skill_sightings_recent_idx on kakao_skill_sightings (last_seen_at desc);

-- 대표가 고른 연결도 고객의 연결과 같은 규칙(한 신청에 한 카카오)으로 남긴다.
alter table kakao_links drop constraint if exists kakao_links_linked_via_check;
alter table kakao_links add constraint kakao_links_linked_via_check
  check (linked_via in ('apply_link', 'link_code', 'signed_entry', 'admin'));
-- entry 안의 목적: entry=[내 신청] 등, apply=[신청서 작성]. 자동연결 증거는 apply 만 본다.
alter table kakao_link_codes add column if not exists purpose text not null default 'entry';

-- feat/kakao-notify: 대표의 카카오톡 "나와의 채팅" 알림. 한 줄만 (id = 1).
--   토큰은 AES-256-GCM 으로 암호화한 값만 (키는 KAKAO_NOTIFY_TOKEN_KEY). 마지막 보내기의 결과는 코드만 남긴다.
create table if not exists kakao_notify (
  id smallint primary key default 1 check (id = 1),
  access_token_enc text,
  access_expires_at timestamptz,
  refresh_token_enc text,
  refresh_expires_at timestamptz,
  connected_at timestamptz,
  needs_reconnect boolean not null default false,
  last_send_at timestamptz,
  last_send_ok boolean,
  last_send_code text
);
-- OAuth 의 state (해시만, 10분, 한 번만)
create table if not exists kakao_notify_oauth_states (
  state_hash text primary key,
  expires_at timestamptz not null
);

-- feat/kakao-notify-multi: 알림을 받는 사람 여럿 (대표·지인 …). 더하기만 한다 (kakao_notify 는 지우지 않는다: 되돌릴 때 예전 판이 쓴다).
--   한 사람마다 한 줄. 토큰은 kakao_notify 와 같이 AES-256-GCM 으로 암호화한 값만. label 은 관리자가 붙이는 부르는 이름.
create table if not exists kakao_notify_recipients (
  id serial primary key,
  label text not null check (char_length(label) between 1 and 20),
  access_token_enc text,
  access_expires_at timestamptz,
  refresh_token_enc text not null,
  refresh_expires_at timestamptz not null,
  connected_at timestamptz not null,
  needs_reconnect boolean not null default false,
  last_send_at timestamptz,
  last_send_ok boolean,
  last_send_code text,
  created_at timestamptz not null default now()
);
-- 초대 링크 (관리 화면 → 지인). 토큰은 해시만, 24시간, 한 번만
create table if not exists kakao_notify_invites (
  id serial primary key,
  token_hash text not null unique,
  label text not null check (char_length(label) between 1 and 20),
  created_at timestamptz not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  recipient_id integer
);
-- state 가 어느 길(관리/초대)·어느 사람·어느 초대의 것인지. 예전 판의 state(이 칸이 빈 것)는 관리의 새 연결로 본다
alter table kakao_notify_oauth_states add column if not exists via text;
alter table kakao_notify_oauth_states add column if not exists recipient_id integer;
alter table kakao_notify_oauth_states add column if not exists invite_id integer;
alter table kakao_notify_oauth_states add column if not exists label text;
-- 예전의 한 줄(대표의 연결)을 받는 사람 1 번으로 한 번만 옮긴다 (다시 연결하지 않아도 되게). moved_at 이 있으면 다시 옮기지 않는다
alter table kakao_notify add column if not exists moved_at timestamptz;
with moved as (
  update kakao_notify set moved_at = now() where id = 1 and moved_at is null returning *
)
insert into kakao_notify_recipients (label, access_token_enc, access_expires_at, refresh_token_enc, refresh_expires_at, connected_at,
  needs_reconnect, last_send_at, last_send_ok, last_send_code)
select '대표', access_token_enc, access_expires_at, refresh_token_enc, refresh_expires_at, coalesce(connected_at, now()),
  needs_reconnect, last_send_at, last_send_ok, last_send_code
from moved where refresh_token_enc is not null and refresh_expires_at is not null;
`;

/** 마이그레이션이 겹치지 않게 잡는 advisory lock 의 번호 (아무 수나 고정) */
const MIGRATE_LOCK = 7_340_331;

/**
 * SCHEMA 를 올린다. 몇 번 돌려도 같다. 제휴 부동산의 처음 목록은 DB 마다 한 번만 넣는다 (seedPartnerAgencies).
 * Postgres 에서는 프로세스가 동시에 떠도 `drop constraint → add constraint` 가 겹치지 않게
 * advisory lock 을 잡고 한 트랜잭션으로 돌린다. (PGlite 는 연결이 하나라 그대로 한 트랜잭션)
 */
export async function migrate(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    if (tx.kind === "postgres") await tx.query("select pg_advisory_xact_lock($1)", [MIGRATE_LOCK]);
    await tx.exec(SCHEMA);
    await seedPartnerAgencies(tx);
  });
}

/** 테스트용: 메모리에만 있는 DB */
export async function createMemoryDb(): Promise<Db> {
  const p = new PGlite();
  const db = wrapPglite(p, p);
  await migrate(db);
  return db;
}

/** 로컬 실행용: 폴더에 저장되는 DB */
export async function createFileDb(dir: string): Promise<Db> {
  const p = new PGlite(dir);
  const db = wrapPglite(p, p);
  await migrate(db);
  return db;
}

export type PgOptions = {
  /** 테스트용: 이 schema 를 만들고 search_path 로 쓴다 (이름은 [a-z0-9_] 만) */
  schema?: string;
  max?: number;
  /** 비밀번호. 없으면 PGPASSWORD 환경 변수 (URL 에 넣지 않아도 되게: 특수 문자를 URL 인코딩할 필요가 없다) */
  password?: string;
  /** 연결을 기다리는 최대 시간 (기본 10초). 응답이 없는 DB 에 멈춰 있지 않게 */
  connectTimeoutMs?: number;
  /** 문장 하나의 최대 시간 (기본 30초) */
  statementTimeoutMs?: number;
  /** 시작할 때 마이그레이션 (기본 true) */
  migrate?: boolean;
};

/** pg.Pool 설정 (시간 제한의 기본값을 한곳에) */
export function pgPoolConfig(url: string, opts: PgOptions, env: Record<string, string | undefined> = process.env): pg.PoolConfig {
  const password = opts.password ?? (env.PGPASSWORD || undefined);
  // pg 는 connectionString 을 풀어 다른 값을 덮어쓰므로, 비밀번호는 URL 객체로 넣는다 (특수 문자는 여기서 인코딩된다)
  let connectionString = url;
  if (password !== undefined) {
    const u = new URL(url);
    if (!u.password) {
      u.password = encodeURIComponent(password);
      connectionString = u.toString();
    }
  }
  return {
    connectionString,
    max: opts.max ?? 5,
    connectionTimeoutMillis: opts.connectTimeoutMs ?? 10_000,
    statement_timeout: opts.statementTimeoutMs ?? 30_000,
    idle_in_transaction_session_timeout: 60_000,
    ...(opts.schema ? { options: `-c search_path=${opts.schema}` } : {}),
  };
}

/** Postgres (`pg` Pool). 비밀번호는 URL 대신 PGPASSWORD (또는 opts.password) 로 줄 수 있다. */
export async function createPgDb(url: string, opts: PgOptions = {}): Promise<Db> {
  const { schema } = opts;
  if (schema !== undefined && !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error("schema 이름이 올바르지 않습니다");
  const config = pgPoolConfig(url, opts);
  if (schema) {
    const { options: _ignored, ...bootConfig } = config;
    const boot = new pg.Client(bootConfig);
    await boot.connect();
    try {
      await boot.query(`create schema if not exists ${schema}`);
    } finally {
      await boot.end();
    }
  }
  const pool = new pg.Pool(config);
  // 쉬고 있는 연결이 끊겨도(DB 재시작 등) 프로세스가 죽지 않게. 다음 query 가 새 연결을 만든다.
  pool.on("error", () => {});
  const db = wrapPg(pool, pool);
  try {
    if (opts.migrate !== false) await migrate(db);
    else await db.query("select 1");
  } catch (e) {
    await pool.end().catch(() => {});
    throw e;
  }
  return db;
}

export type DbTarget = { kind: "pglite"; dir: string } | { kind: "postgres"; url: string };

/** DATABASE_URL 이 있으면 Postgres, 없으면 PGlite (DATA_DIR, 없으면 ./data/pglite) */
export function dbTargetFromEnv(env: Record<string, string | undefined>, cwd: string): DbTarget {
  const url = env.DATABASE_URL?.trim();
  if (url) {
    if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL 은 postgres:// 또는 postgresql:// 로 시작해야 합니다");
    return { kind: "postgres", url };
  }
  return { kind: "pglite", dir: env.DATA_DIR?.trim() || path.join(cwd, "data", "pglite") };
}

export async function createDbFromEnv(env: Record<string, string | undefined>, cwd: string): Promise<Db> {
  const t = dbTargetFromEnv(env, cwd);
  return t.kind === "postgres" ? createPgDb(t.url) : createFileDb(t.dir);
}
