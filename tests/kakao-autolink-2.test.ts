import { describe, expect, it } from "vitest";
import { DEFAULT_CONSENT, FIXED_NOW, sampleForm, setup } from "./helpers";
import { issueEntryToken, kakaoUserHash, unlinkKakao } from "../src/lib/kakao-link";
import {
  autoLinkByApplyEvidence,
  contactIntentOf,
  handleUnlinkedContactMessage,
  linkByAdminSelectedSighting,
  recentKakaoCandidates,
  recordKakaoSighting,
  sightingDisplayToken,
  summarizeKakaoMessage,
  SIGHTING_WINDOW_MS,
} from "../src/lib/kakao-candidates";
import { isEntryOnly, parseMyKey } from "../app/my/my-link";
import { migrate } from "../src/lib/db";

const KEY = "test-only-link-key-0123456789abcdef0123";
const NOW = FIXED_NOW;
const privacy = DEFAULT_CONSENT.privacy.version;

async function newApp(w: Awaited<ReturnType<typeof setup>>) {
  const r = await w.svc.submit(sampleForm());
  if (!r.ok) throw new Error(r.message);
  return r;
}

describe("/my 와 /apply 의 서명 토큰", () => {
  it("/my#e= 만 오면 화면을 불러오는 중으로 두지 않고 로그인 카드 조건이 된다", () => {
    const only = parseMyKey("#e=e.abcdefghijabcdefghijabcdefghij.1abcde.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    expect(only).toMatchObject({ kind: "t", value: "" });
    expect(isEntryOnly(only)).toBe(true);
    const withLogin = parseMyKey("#t=customer-token&e=e.abcdefghijabcdefghijabcdefghij.1abcde.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    expect(isEntryOnly(withLogin)).toBe(false);
  });

  it("봇 버튼의 /apply#e= 로 낸 신청은 고객 입력 없이 연결된다", async () => {
    const w = await setup(NOW);
    const userHash = kakaoUserHash(KEY, "apply-user");
    const token = await issueEntryToken(w.db, KEY, userHash, NOW, 30 * 60_000, "apply");
    w.setNow(new Date(NOW.getTime() + 5 * 60_000));
    const r = await w.svc.submit(sampleForm(), { kakaoEntryToken: token, kakaoLinkKey: KEY });
    expect(r).toMatchObject({ ok: true, kakaoLinked: true });
    expect(await w.db.query("select 1 from kakao_links")).toHaveLength(1);
    expect(await w.svc.listForKakaoUser(userHash)).toHaveLength(1);
  });
});

describe("신청 후 카카오 채팅의 연결 단서", () => {
  it("같은 사용자가 /apply 토큰을 받은 뒤 정확한 신청번호를 보내면 자동 연결한다", async () => {
    const w = await setup(NOW);
    const rawKey = "chat-apply-user";
    const userHash = kakaoUserHash(KEY, rawKey);
    await issueEntryToken(w.db, KEY, userHash, NOW, 30 * 60_000, "apply");
    w.setNow(new Date(NOW.getTime() + 5 * 60_000));
    const app = await newApp(w);
    const r = await handleUnlinkedContactMessage(w.db, w.svc, KEY, rawKey, `제 신청번호는 ${app.refNo} 입니다`, privacy, w.svc ? new Date(NOW.getTime() + 6 * 60_000) : new Date());
    expect(r).toMatchObject({ ok: true, already: false });
    expect((await w.svc.getForAdmin(app.id))!.kakaoLinked).toBe(true);
    expect(await w.svc.listForKakaoUser(userHash)).toHaveLength(1);
  });

  it("같은 /apply 증거가 없는 다른 사용자는 같은 번호로도 자동 연결하지 않는다", async () => {
    const w = await setup(NOW);
    const ownerHash = kakaoUserHash(KEY, "owner-chat");
    await issueEntryToken(w.db, KEY, ownerHash, NOW, 30 * 60_000, "apply");
    w.setNow(new Date(NOW.getTime() + 5 * 60_000));
    const app = await newApp(w);
    const attacker = "attacker-chat";
    const attackerHash = kakaoUserHash(KEY, attacker);
    const r = await handleUnlinkedContactMessage(w.db, w.svc, KEY, attacker, app.refNo, privacy, new Date(NOW.getTime() + 6 * 60_000));
    expect(r).toMatchObject({ ok: false, reason: "NO_EVIDENCE" });
    expect((await w.svc.getForAdmin(app.id))!.kakaoLinked).toBe(false);
    expect(await w.svc.listForKakaoUser(attackerHash)).toHaveLength(0);
  });

  it("이름·전화는 자동으로 잇지 않고 마스크 후보만 남긴다", async () => {
    const w = await setup(NOW);
    const rawKey = "phone-chat-user";
    const userHash = kakaoUserHash(KEY, rawKey);
    await issueEntryToken(w.db, KEY, userHash, NOW, 30 * 60_000, "apply");
    w.setNow(new Date(NOW.getTime() + 5 * 60_000));
    await newApp(w);
    const r = await handleUnlinkedContactMessage(w.db, w.svc, KEY, rawKey, "제 전화는 090-1234-5678 입니다", privacy, new Date(NOW.getTime() + 6 * 60_000));
    expect(r).toBeNull();
    expect(await w.db.query("select 1 from kakao_links")).toHaveLength(0);
    const [row] = await w.db.query<{ last_message: string; user_hash: string }>("select last_message, user_hash from kakao_skill_sightings where user_hash = $1", [userHash]);
    expect(row.last_message).toContain("전화 09**78");
    expect(row.last_message).not.toContain("1234");
    expect(row.user_hash).toBe(userHash);
  });

  it("오래된 증거로는 잇지 않는다", async () => {
    const w = await setup(NOW);
    const rawKey = "old-evidence";
    const userHash = kakaoUserHash(KEY, rawKey);
    await issueEntryToken(w.db, KEY, userHash, NOW, 30 * 60_000, "apply");
    w.setNow(new Date(NOW.getTime() + 45 * 60_000));
    const app = await newApp(w);
    const r = await handleUnlinkedContactMessage(w.db, w.svc, KEY, rawKey, app.refNo, privacy, new Date(NOW.getTime() + 46 * 60_000));
    expect(r).toMatchObject({ ok: false, reason: "NO_EVIDENCE" });
    expect(await w.db.query("select 1 from kakao_links")).toHaveLength(0);
  });

  it("신청 뒤 24시간이 지난 번호로는 채팅 자동연결을 하지 않는다 (대표 확인으로만)", async () => {
    const w = await setup(NOW);
    const rawKey = "late-ref-user";
    const userHash = kakaoUserHash(KEY, rawKey);
    await issueEntryToken(w.db, KEY, userHash, NOW, 30 * 60_000, "apply");
    w.setNow(new Date(NOW.getTime() + 5 * 60_000));
    const app = await newApp(w);
    const r = await handleUnlinkedContactMessage(w.db, w.svc, KEY, rawKey, app.refNo, privacy, new Date(NOW.getTime() + 5 * 60_000 + 25 * 3600_000));
    expect(r).toMatchObject({ ok: false, reason: "NO_EVIDENCE" });
    expect(await w.db.query("select 1 from kakao_links")).toHaveLength(0);
  });

  it("[내 신청] 용 토큰만으로는 신청 후 채팅 자동연결을 하지 않는다", async () => {
    const w = await setup(NOW);
    const rawKey = "my-entry-only";
    const userHash = kakaoUserHash(KEY, rawKey);
    await issueEntryToken(w.db, KEY, userHash, NOW);
    w.setNow(new Date(NOW.getTime() + 5 * 60_000));
    const app = await newApp(w);
    const r = await handleUnlinkedContactMessage(w.db, w.svc, KEY, rawKey, app.refNo, privacy, new Date(NOW.getTime() + 6 * 60_000));
    expect(r).toMatchObject({ ok: false, reason: "NO_EVIDENCE" });
    expect(await w.db.query("select 1 from kakao_links")).toHaveLength(0);
  });
});

describe("대표의 수동 연결·해제", () => {
  it("최근 미연결 상담만 고를 수 있고, 고른 지문으로만 한 신청에 한 번 잇는다", async () => {
    const w = await setup(NOW);
    const app = await newApp(w);
    const rawKey = "manual-chat";
    const userHash = kakaoUserHash(KEY, rawKey);
    await recordKakaoSighting(w.db, userHash, "테스트 홍길동입니다", NOW);
    const candidates = await recentKakaoCandidates(w.db, app.id, NOW);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].summary).not.toContain("테스트 홍길동");
    expect(JSON.stringify(candidates)).not.toContain(userHash);

    const wrong = await linkByAdminSelectedSighting(w.db, "0".repeat(32), app.id, privacy, NOW);
    expect(wrong).toMatchObject({ ok: false, reason: "NO_SIGHTING" });
    const ok = await linkByAdminSelectedSighting(w.db, candidates[0].displayToken, app.id, privacy, NOW);
    expect(ok).toMatchObject({ ok: true });
    expect(await recentKakaoCandidates(w.db, app.id, NOW)).toHaveLength(0);
    expect(await unlinkKakao(w.db, app.id)).toBe(true);
    expect((await w.svc.getForAdmin(app.id))!.kakaoLinked).toBe(false);
  });

  it("14일이 지난 상담은 후보에서 사라진다", async () => {
    const w = await setup(NOW);
    const app = await newApp(w);
    const userHash = kakaoUserHash(KEY, "old-manual-chat");
    await recordKakaoSighting(w.db, userHash, "문의", new Date(NOW.getTime() - SIGHTING_WINDOW_MS - 60_000));
    expect(await recentKakaoCandidates(w.db, app.id, NOW)).toHaveLength(0);
  });
});

describe("기동 때마다 도는 SCHEMA", () => {
  it("대표 연결(linked_via=admin) 행이 있어도 다시 migrate 할 수 있다", async () => {
    const w = await setup(NOW);
    const app = await newApp(w);
    await w.db.query("insert into kakao_links (application_id, user_hash, linked_at, linked_via) values ($1, $2, $3, 'admin')", [app.id, kakaoUserHash(KEY, "admin-picked"), NOW]);
    await expect(migrate(w.db)).resolves.toBeUndefined();
    expect(await w.db.query("select 1 from kakao_links where linked_via = 'admin'")).toHaveLength(1);
  });
});

describe("최소 모양·추출", () => {
  it("신청번호·전화를 찾고 요약에는 원문 일부를 남기지 않는다", () => {
    expect(contactIntentOf("CC234567 입니다")).toMatchObject({ ref: "CC234567" });
    expect(contactIntentOf("전화 ０９０-１２３４-５６７８")).toMatchObject({ phone: "090-1234-5678" });
    const s = summarizeKakaoMessage("제 전화는 090-1234-5678 이고 이름은 테스트 홍길동입니다");
    expect(s.summary).toContain("전화 09**78");
    expect(s.summary).not.toContain("090-1234-5678");
    expect(s.chars).toBeGreaterThan(0);
  });

  it("대표 지문은 user_hash 를 되돌릴 수 없는 고정 지문으로 만든다", () => {
    const userHash = "a".repeat(64);
    expect(sightingDisplayToken(userHash)).toMatch(/^[0-9a-f]{32}$/);
    expect(autoLinkByApplyEvidence).toBeTypeOf("function");
  });
});
