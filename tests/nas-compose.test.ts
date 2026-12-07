import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * NAS(UGREEN) 용 compose (deploy/nas) 의 약속을 `docker compose config` 로 풀어서 확인한다.
 * - 이름·네트워크·볼륨은 cleancare- 로 시작 (NAS 의 다른 컨테이너와 부딪치지 않게)
 * - 지금은 사내 전용: app 만 NAS 의 사내 주소 10.10.10.3:3330 에 연다 (공개 도메인 없음). TRUSTED_PROXY_HOPS=0, ADMIN_COOKIE_SECURE=false
 * - 공개할 때만 --profile tunnel + PUBLIC_BASE_URL: cloudflared 가 뜨고 app 의 공개 입구 3331 (호스트 포트 없음, cloudflared 1단). 토큰은 파일
 * - 이미지는 linux/amd64 (UGREEN DXP4800 Plus = Intel x86). 시험용 덧씌우기는 127.0.0.1 만
 * - 보관 기간 기본 5년 (1825일), 포트 3330
 * 이 테스트는 docker CLI 가 필요하다 (.env 는 읽지 않는다: 빈 --env-file 을 준다).
 */
const root = path.resolve(import.meta.dirname, "..");
const nasDir = path.join(root, "deploy", "nas");
const composeFile = path.join(nasDir, "docker-compose.yml");
const localTestFile = path.join(nasDir, "compose.local-test.yml");
const NAS_IP = "10.10.10.3";
const tmp = mkdtempSync(path.join(tmpdir(), "cleancare-nas-compose-"));
const emptyEnv = path.join(tmp, "empty.env");
writeFileSync(emptyEnv, "");
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const REQUIRED = {
  POSTGRES_PASSWORD: "dummy-pg",
  ADMIN_USERNAME: "dummy-owner",
  ADMIN_PASSWORD_HASH: "dummy-hash",
  // 시험용 자리 (저장소 안). NAS 에서는 클린케어 전용 공유 폴더 CleanCareClaening 안의 경로 (REVIEW-cancel M1)
  BACKUP_DIR: path.join(nasDir, "backups"),
};
/** 공개(--profile tunnel)할 때 */
const PUBLIC_ENV = { PUBLIC_BASE_URL: "https://apply.example.jp" };

type Svc = {
  container_name?: string;
  image?: string;
  environment?: Record<string, string>;
  ports?: { host_ip?: string; published?: string; target: number }[];
  networks?: Record<string, unknown>;
  command?: string[];
  profiles?: string[];
  platform?: string;
};
type Config = {
  name: string;
  services: Record<string, Svc>;
  networks?: Record<string, { name: string; internal?: boolean }>;
  volumes?: Record<string, { name: string }>;
};

function config(extraEnv: Record<string, string> = {}, files = [composeFile], profiles: string[] = []): Config {
  const args = ["compose", "--env-file", emptyEnv, ...files.flatMap((f) => ["-f", f]), ...profiles.flatMap((p) => ["--profile", p]), "config", "--format", "json"];
  const out = execFileSync("docker", args, {
    cwd: tmp,
    env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? tmp, ...REQUIRED, ...extraEnv },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out) as Config;
}
/** 공개할 때의 모양 (--profile tunnel + PUBLIC_BASE_URL) */
const tunnel = (extraEnv: Record<string, string> = {}) => config({ ...PUBLIC_ENV, ...extraEnv }, [composeFile], ["tunnel"]);

describe("NAS compose (deploy/nas/docker-compose.yml)", () => {
  const c = config();

  it("평소에는 app · postgres · backup 만 뜬다 (cloudflared 는 --profile tunnel 일 때만, Caddy 는 없다)", () => {
    expect(Object.keys(c.services).sort()).toEqual(["app", "backup", "postgres"]);
    expect(Object.keys(tunnel().services).sort()).toEqual(["app", "backup", "cloudflared", "postgres"]);
  });

  it("이미지는 모두 linux/amd64 (UGREEN DXP4800 Plus = Intel x86)", () => {
    for (const [k, s] of Object.entries(c.services)) expect(s.platform, k).toBe("linux/amd64");
  });

  it("Cloudflare 토큰이 없어도 뜬다 (공개하지 않는 지금은 필요 없음). 토큰은 환경 변수로 받지 않는다", () => {
    expect(() => config()).not.toThrow();
    expect(readFileSync(composeFile, "utf8")).not.toMatch(/CLOUDFLARE_TUNNEL_TOKEN|TUNNEL_TOKEN:/);
  });

  it("프로젝트·컨테이너·네트워크·볼륨 이름이 모두 cleancare- 로 시작", () => {
    expect(c.name).toMatch(/^cleancare-/);
    for (const [k, s] of Object.entries(c.services)) expect(s.container_name, k).toMatch(/^cleancare-/);
    expect(Object.keys(c.networks ?? {}).length).toBeGreaterThan(0);
    for (const n of Object.values(c.networks ?? {})) expect(n.name).toMatch(/^cleancare-/);
    expect(Object.keys(c.volumes ?? {}).length).toBeGreaterThan(0);
    for (const v of Object.values(c.volumes ?? {})) expect(v.name).toMatch(/^cleancare-/);
  });

  it("호스트로 여는 포트는 app 의 10.10.10.3:3330 하나뿐 (0.0.0.0·다른 주소에는 열지 않는다)", () => {
    expect((c.services.app.ports ?? []).map((p) => [p.host_ip, String(p.published), p.target])).toEqual([[NAS_IP, "3330", 3330]]);
    for (const k of ["postgres", "backup"]) expect(c.services[k].ports ?? [], k).toEqual([]);
  });

  it("DB 네트워크는 internal (밖으로 나가지 못함), cloudflared 는 DB 네트워크에 없다", () => {
    const nets = c.networks ?? {};
    const pgNets = Object.keys(c.services.postgres.networks ?? {});
    expect(pgNets.length).toBe(1);
    expect(nets[pgNets[0]].internal).toBe(true);
    expect(Object.keys(tunnel().services.cloudflared.networks ?? {})).not.toContain(pgNets[0]);
    expect(Object.keys(c.services.backup.networks ?? {})).toEqual(pgNets);
  });

  it("app: 포트 3330, 사내 직접 접속이라 TRUSTED_PROXY_HOPS=0·ADMIN_COOKIE_SECURE=false, 주소 기본 http://10.10.10.3:3330, 보관 기간 기본 5년 = 1825일", () => {
    const e = c.services.app.environment ?? {};
    expect(e.PORT).toBe("3330");
    expect(e.TRUSTED_PROXY_HOPS).toBe("0");
    expect(e.ADMIN_COOKIE_SECURE).toBe("false");
    expect(e.APP_BASE_URL).toBe(`http://${NAS_IP}:3330`);
    expect(e.RETENTION_DAYS_DONE).toBe("1825");
    expect(e.RETENTION_DAYS_CLOSED).toBe("1825");
  });

  it("AI: LLM_* 는 비어 있는 것이 기본, 카카오 스킬은 기본 꺼짐, FAQ 폴더는 읽기 전용으로 연결", () => {
    const e = c.services.app.environment ?? {};
    expect(e.LLM_BASE_URL).toBe("");
    expect(e.LLM_MODEL).toBe("");
    expect(e.LLM_API_KEY).toBe("");
    expect(e.LLM_TIMEOUT_MS).toBe("");
    expect(e.LLM_REASONING).toBe("off");
    expect(e.LLM_MAX_TOKENS).toBe("");
    expect(e.KAKAO_SKILL_ENABLED).toBe("false");
    expect(e.KAKAO_SKILL_SECRET).toBe("");
    expect(e.KAKAO_CALLBACK_HOSTS).toBe("bot-api.kakao.com");
    expect(e.KAKAO_REPLY_MODE).toBe("faq-only");
    const vols = (c.services.app as { volumes?: { type: string; source?: string; target: string; read_only?: boolean }[] }).volumes ?? [];
    const faq = vols.find((v) => v.target === "/app/content/ai");
    expect(faq?.type).toBe("bind");
    expect(faq?.read_only).toBe(true);
    expect(path.resolve(faq?.source ?? "/")).toBe(path.join(root, "content", "ai"));
    const on = config({ LLM_BASE_URL: "http://192.0.2.10:11434/v1", LLM_MODEL: "test-model", KAKAO_SKILL_ENABLED: "true" }).services.app.environment ?? {};
    expect(on.LLM_BASE_URL).toBe("http://192.0.2.10:11434/v1");
    expect(on.LLM_MODEL).toBe("test-model");
    expect(on.KAKAO_SKILL_ENABLED).toBe("true");
  });

  it("보관 기간은 환경 변수로 바꿀 수 있다", () => {
    const e = config({ RETENTION_DAYS_DONE: "730", RETENTION_DAYS_CLOSED: "90" }).services.app.environment ?? {};
    expect(e.RETENTION_DAYS_DONE).toBe("730");
    expect(e.RETENTION_DAYS_CLOSED).toBe("90");
  });

  it("DB 는 기본이 NAS 의 postgres, DATABASE_URL·DATABASE_PASSWORD 로 바꿔 끼울 수 있다 (Supabase 로 옮길 때)", () => {
    const e = c.services.app.environment ?? {};
    expect(e.DATABASE_URL).toBe("postgres://intake@postgres:5432/intake");
    expect(e.PGPASSWORD).toBe(REQUIRED.POSTGRES_PASSWORD);
    const s = config({ DATABASE_URL: "postgresql://u@db.example.invalid:5432/postgres", DATABASE_PASSWORD: "other" }).services.app.environment ?? {};
    expect(s.DATABASE_URL).toBe("postgresql://u@db.example.invalid:5432/postgres");
    expect(s.PGPASSWORD).toBe("other");
  });

  it("공개할 때 (--profile tunnel): 사내 포트 10.10.10.3:3330 은 그대로 (관리 화면은 사내에서), 사내 입구는 TRUSTED_PROXY_HOPS=0·ADMIN_COOKIE_SECURE=false 그대로", () => {
    const p = tunnel();
    expect(p.services.app.ports).toEqual([expect.objectContaining({ host_ip: NAS_IP, published: "3330", target: 3330 })]);
    for (const k of ["backup", "cloudflared", "postgres"]) expect(p.services[k].ports ?? [], k).toEqual([]);
    expect(p.services.app.environment?.TRUSTED_PROXY_HOPS).toBe("0");
    expect(p.services.app.environment?.ADMIN_COOKIE_SECURE).toBe("false");
    expect(p.services.cloudflared.platform).toBe("linux/amd64");
    expect(p.services.cloudflared.container_name).toBe("cleancare-cloudflared");
    expect(p.services.cloudflared.profiles).toEqual(["tunnel"]);
  });

  it("공개 입구: PUBLIC_BASE_URL 을 적을 때만 app 의 PUBLIC_PORT=3331 (호스트에는 열지 않음, cloudflared 1단 = PUBLIC_PROXY_HOPS=1)", () => {
    const off = c.services.app.environment ?? {};
    expect(off.PUBLIC_BASE_URL).toBe("");
    expect(off.PUBLIC_PORT).toBe("");
    const e = tunnel().services.app.environment ?? {};
    expect(e.PUBLIC_BASE_URL).toBe("https://apply.example.jp");
    expect(e.PUBLIC_PORT).toBe("3331");
    expect(e.PUBLIC_PROXY_HOPS).toBe("1");
    expect((tunnel().services.app.ports ?? []).some((x) => x.target === 3331)).toBe(false);
  });

  it("REVIEW-public L6: 3331 은 어디에도 내지 않는다 (ports·expose 에 3331 이 없고, 풀어 쓴 설정에도 3331 을 여는 줄이 없다)", () => {
    const text = readFileSync(composeFile, "utf8");
    expect(text).not.toMatch(/^\s*expose\s*:/m);
    expect(text).not.toMatch(/- "?[^\n]*:3331"?$/m);
    for (const [k, s] of Object.entries(tunnel().services)) {
      expect((s.ports ?? []).map((x) => x.target), k).not.toContain(3331);
      expect(((s as { expose?: string[] }).expose ?? []).map(String), k).not.toContain("3331");
    }
  });

  it("cloudflared: 토큰은 파일에서 (--token-file + compose 의 secrets). 환경 변수·compose 에 값이 없다. 앱 쪽 네트워크에만", () => {
    const p = tunnel({ TUNNEL_TOKEN_FILE: path.join(tmp, "tok") });
    const cf = p.services.cloudflared as Svc & { secrets?: { source: string; target?: string }[] };
    expect(cf.image).toMatch(/^cloudflare\/cloudflared:\d{4}\.\d+\.\d+$/);
    expect(cf.command).toEqual(["tunnel", "--no-autoupdate", "run", "--token-file", "/run/secrets/cloudflared_tunnel_token"]);
    // REVIEW-tunnel M2: PUBLIC_BASE_URL 이 비면 토큰 파일의 이름이 비어 연결하지 않는다 (compose 는 멈추지 않는다: 평소의 up 을 깨지 않게)
    const noBase = config({ PUBLIC_BASE_URL: "" }, [composeFile], ["tunnel"]).services.cloudflared;
    expect(noBase.command).toEqual(["tunnel", "--no-autoupdate", "run", "--token-file", "/run/secrets/"]);
    expect(() => config({ PUBLIC_BASE_URL: "" })).not.toThrow();
    expect(cf.environment ?? {}).toEqual({});
    expect(cf.secrets?.map((x) => x.source)).toEqual(["cloudflared_tunnel_token"]);
    const sec = (p as Config & { secrets?: Record<string, { file?: string }> }).secrets ?? {};
    expect(sec.cloudflared_tunnel_token?.file).toBe(path.join(tmp, "tok"));
    // 기본 자리는 app 이 보는 secrets 폴더(/run/intake-secrets)와 다른 곳, git 에서 빠진다
    const def = (tunnel() as Config & { secrets?: Record<string, { file?: string }> }).secrets?.cloudflared_tunnel_token?.file ?? "";
    expect(def).toBe(path.join(nasDir, "secrets-tunnel", "cloudflared-token"));
    expect(readFileSync(path.join(root, ".gitignore"), "utf8").split("\n")).toContain("secrets-tunnel/");
    expect(readFileSync(path.join(root, ".dockerignore"), "utf8")).toMatch(/secrets-tunnel/);
    // app 은 토큰 파일을 보지 못한다 (secrets 를 받지 않는다)
    expect((p.services.app as { secrets?: unknown[] }).secrets).toBeUndefined();
    expect(Object.keys(cf.networks ?? {})).toEqual(["edge"]);
    expect(Object.keys(p.services.app.networks ?? {})).toContain("edge");
  });

  it("cloudflared: 권한을 버린다 (cap_drop ALL · no-new-privileges), 호스트 이름 공간·특권 없음", () => {
    const cf = tunnel().services.cloudflared as Svc & { cap_drop?: string[]; cap_add?: string[]; security_opt?: string[]; privileged?: boolean; network_mode?: string; volumes?: unknown[] };
    expect(cf.cap_drop).toEqual(["ALL"]);
    expect(cf.cap_add).toBeUndefined();
    expect(cf.security_opt).toEqual(["no-new-privileges:true"]);
    expect(cf.privileged ?? false).toBe(false);
    expect(cf.network_mode).toBeUndefined();
    expect(cf.volumes ?? []).toEqual([]);
  });

  it("BACKUP_DIR 가 없으면 compose config 가 거절한다 (적는 것을 잊고 엉뚱한 곳에 백업하지 않게, REVIEW-cancel M1)", () => {
    expect(() => config({ BACKUP_DIR: "" })).toThrow(/CleanCareClaening/);
    expect(() => config({ ...PUBLIC_ENV, BACKUP_DIR: "" }, [composeFile], ["tunnel"])).toThrow(/CleanCareClaening/);
    const text = readFileSync(composeFile, "utf8");
    expect(text).toContain("${BACKUP_DIR:?");
    expect(text).not.toMatch(/\$\{BACKUP_DIR:-/);
    const vols = (c.services.backup as { volumes?: { source?: string; target: string }[] }).volumes ?? [];
    expect(vols.find((v) => v.target === "/backups")?.source).toBe(REQUIRED.BACKUP_DIR);
  });

  it("토큰·비밀번호가 없으면 compose 가 멈춘다 (빈 값으로 뜨지 않게)", () => {
    for (const k of Object.keys(REQUIRED)) {
      expect(() => config({ [k]: "" }), k).toThrow();
    }
  });

  it("이미지는 판을 고정 (latest·판 없음 금지): 태그가 숫자 판으로 시작 (직접 빌드하는 app 만 :local)", () => {
    for (const [k, s] of Object.entries(c.services)) {
      if (k === "app") {
        expect(s.image).toBe("cleancare-intake-app:local");
        continue;
      }
      expect(s.image, k).toMatch(/^[\w./-]+:\d+(\.\d+)*(-[\w.-]+)?$/);
    }
  });

  it("비밀 값에 기본값이 없다 (REVIEW-nas L2): PASSWORD·TOKEN·HASH·SECRET 의 ${X:-값} 금지 (다른 변수로 넘기는 것만)", () => {
    const text = readFileSync(composeFile, "utf8");
    const secretName = (n: string) => !/_FILE$/.test(n) && n.split("_").some((p) => ["PASSWORD", "TOKEN", "HASH", "SECRET", "KEY"].includes(p));
    const bad = [...text.matchAll(/\$\{([A-Z0-9_]+):?-([^}$]+)\}/g)].filter((m) => secretName(m[1])).map((m) => m[0]);
    expect(bad).toEqual([]);
    // 풀어 놓은 값도 넘긴 값 그대로 (어디서도 다른 값이 끼어들지 않음)
    expect(c.services.postgres.environment?.POSTGRES_PASSWORD).toBe(REQUIRED.POSTGRES_PASSWORD);
    expect(c.services.backup.environment?.PGPASSWORD).toBe(REQUIRED.POSTGRES_PASSWORD);
    expect(c.services.app.environment?.ADMIN_PASSWORD_HASH).toBe(REQUIRED.ADMIN_PASSWORD_HASH);
  });

  it("비밀 값은 반드시 ${X:?…} (빈 기본값 ${X:-}·${X-} 도 금지, 다른 변수로 넘기는 ${X:-${Y…}} 만 허용) (REVIEW-nas R4)", () => {
    const text = readFileSync(composeFile, "utf8");
    const secretName = (n: string) =>
      !/_(FILE|DIR|URL)$/.test(n) && n.split("_").some((p) => ["PASSWORD", "TOKEN", "HASH", "SECRET", "KEY"].includes(p));
    // 없어도 되는 비밀 (비어 있으면 앱이 닫힌 쪽으로 동작): KAKAO_SKILL_SECRET 이 비면 /api/kakao/skill 은 404,
    // LLM_API_KEY 는 LAN 의 Ollama·LM Studio 에는 없는 것이 보통 (tests/kakao-skill.test.ts·ai-llm.test.ts 에서 확인)
    // KAKAO_LINK_KEY 가 비면 /api/kakao/account 는 503, AI 답에 상태를 붙이지 않는다 (tests/kakao-flow.test.ts)
    // KAKAO_NOTIFY_* 가 비면 대표 알림은 꺼짐. REST 키만 있고 TOKEN_KEY 가 틀리면 시작을 멈춘다 (tests/kakao-notify.test.ts)
    const OPTIONAL = new Set([
      "KAKAO_SKILL_SECRET",
      "LLM_API_KEY",
      "KAKAO_LINK_KEY",
      "KAKAO_NOTIFY_REST_API_KEY",
      "KAKAO_NOTIFY_CLIENT_SECRET",
      "KAKAO_NOTIFY_TOKEN_KEY",
    ]);
    const refs = [...text.matchAll(/\$\{([A-Z0-9_]+)([^A-Z0-9_])/g)].filter((m) => secretName(m[1]) && !OPTIONAL.has(m[1]));
    expect(refs.length).toBeGreaterThan(0);
    const bad = refs
      .filter((m) => {
        const rest = text.slice((m.index ?? 0) + 2 + m[1].length);
        return !(rest.startsWith(":?") || rest.startsWith(":-${"));
      })
      .map((m) => text.slice(m.index, (m.index ?? 0) + 2 + m[1].length + 4));
    expect(bad).toEqual([]);
  });

  it("컨테이너에 호스트 권한을 주지 않는다: cap_add·privileged·pid/ipc/userns_mode/uts/network_mode·devices·security_opt 없음, bind 는 저장소 안만 (docker.sock·/ 금지) (REVIEW-nas R4)", () => {
    type Risky = Svc & {
      cap_add?: string[];
      privileged?: boolean;
      pid?: string;
      ipc?: string;
      devices?: unknown[];
      security_opt?: string[];
      userns_mode?: string;
      uts?: string;
      network_mode?: string;
      volumes?: { type: string; source?: string }[];
    };
    for (const [k, raw] of Object.entries(c.services)) {
      const s = raw as Risky;
      expect(s.cap_add, k).toBeUndefined();
      expect(s.privileged ?? false, k).toBe(false);
      expect(s.pid, k).toBeUndefined();
      expect(s.ipc, k).toBeUndefined();
      expect(s.devices, k).toBeUndefined();
      expect(s.security_opt, k).toBeUndefined();
      // REVIEW-nas 재검수 2 S3: 호스트의 이름 공간(user·uts·network)도 나눠 쓰지 않는다
      expect(s.userns_mode, k).toBeUndefined();
      expect(s.uts, k).toBeUndefined();
      expect(s.network_mode, k).toBeUndefined();
      for (const v of s.volumes ?? []) {
        if (v.type !== "bind") continue;
        const src = path.resolve(v.source ?? "/");
        expect(src.startsWith(root + path.sep), `${k}: ${v.source}`).toBe(true);
        expect(src, k).not.toMatch(/docker\.sock$/);
      }
    }
  });

  it("본문(시험용 compose 도)에 호스트 이름 공간(: host)을 쓰는 줄이 없다 (REVIEW-nas 재검수 2 S3)", () => {
    for (const f of [composeFile, path.join(nasDir, "compose.local-test.yml")]) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/^\s*(pid|ipc|userns_mode|uts|network_mode|cgroup)\s*:\s*["']?host\b/m);
      expect(text, f).not.toMatch(/^\s*userns_mode\s*:/m);
    }
  });

  it("호스트 네트워크를 쓰지 않는다 (본문에 network_mode·privileged 없음). ports 는 app 의 10.10.10.3 한 줄만", () => {
    const text = readFileSync(composeFile, "utf8");
    expect(text).not.toMatch(/^\s*(network_mode|privileged)\s*:/m);
    expect(text.match(/^\s*ports\s*:/gm) ?? []).toHaveLength(1);
    expect(text).toContain(`- "${NAS_IP}:3330:3330"`);
    for (const [k, s] of Object.entries(c.services)) expect((s as { network_mode?: string }).network_mode, k).toBeUndefined();
  });

  it("모두 unless-stopped 로 다시 뜨고, postgres·app 은 healthcheck 가 있다", () => {
    for (const [k, s] of Object.entries(c.services)) expect((s as { restart?: string }).restart, k).toBe("unless-stopped");
    const hc = (c.services.postgres as { healthcheck?: { test?: string[] } }).healthcheck?.test ?? [];
    expect(hc.join(" ")).toContain("pg_isready");
    expect(readFileSync(path.join(root, "Dockerfile"), "utf8")).toMatch(/^HEALTHCHECK .*\n\s+CMD .*\/admin\/login/m);
  });

  it(".env.example 에 compose 가 읽는 이름이 모두 있고, 값은 비어 있다", () => {
    const names = new Set(
      [composeFile].flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\$\{([A-Z_][A-Z0-9_]*)/g)].map((m) => m[1])),
    );
    const lines = readFileSync(path.join(nasDir, ".env.example"), "utf8").split("\n");
    const entries = lines.filter((l) => /^[A-Z_][A-Z0-9_]*=/.test(l));
    for (const l of entries) expect(l, "값을 적지 않는다").toMatch(/^[A-Z_][A-Z0-9_]*=$/);
    const listed = new Set(entries.map((l) => l.slice(0, -1)));
    for (const n of names) expect(listed.has(n), n).toBe(true);
  });
});

describe("Node 판 (REVIEW-nas M4): 지원 중인 LTS(22) 의 공식 이미지, 판까지 고정", () => {
  const NODE = /^node:22\.\d+\.\d+-bookworm-slim$/;
  it("Dockerfile 의 NODE_IMAGE", () => {
    const m = readFileSync(path.join(root, "Dockerfile"), "utf8").match(/^ARG NODE_IMAGE=(\S+)$/m);
    expect(m?.[1]).toMatch(NODE);
  });
  it("시험용 fakeedge 도 같은 이미지", () => {
    const m = readFileSync(path.join(root, "Dockerfile"), "utf8").match(/^ARG NODE_IMAGE=(\S+)$/m);
    expect(config({}, [composeFile, localTestFile]).services.fakeedge.image).toBe(m?.[1]);
  });
});

describe("빌드에 NAS 의 비밀·백업이 들어가지 않는다 (REVIEW-nas L4)", () => {
  it(".dockerignore 가 어느 깊이의 secrets·backups·*.dump·.env 도 뺀다", () => {
    const lines = readFileSync(path.join(root, ".dockerignore"), "utf8").split("\n").map((l) => l.trim());
    for (const want of ["**/secrets", "**/backups", "**/*.dump", "**/.env", "**/.env.*"]) expect(lines, want).toContain(want);
  });
});

describe("시험용 덧씌우기 (compose.local-test.yml)", () => {
  const t = config({}, [composeFile, localTestFile]);
  it("여는 포트는 127.0.0.1 만", () => {
    const ports = Object.values(t.services).flatMap((s) => s.ports ?? []);
    expect(ports.length).toBeGreaterThan(0);
    for (const p of ports) expect(p.host_ip).toBe("127.0.0.1");
  });
  it("cloudflared 는 시험에서 띄우지 않는다 (토큰 없음), 대신 가짜 edge 가 app 의 공개 입구(3331)로. 사내 입구는 공개 때와 같이 0단·secure 없음", () => {
    expect(t.services.cloudflared).toBeUndefined();
    expect(t.services.fakeedge.container_name).toMatch(/^cleancare-/);
    expect(t.services.fakeedge.environment?.UPSTREAM).toBe("http://app:3331");
    const e = t.services.app.environment ?? {};
    expect(e.TRUSTED_PROXY_HOPS).toBe("0");
    expect(e.ADMIN_COOKIE_SECURE).toBe("false");
    expect(e.PUBLIC_PORT).toBe("3331");
    expect(e.PUBLIC_PROXY_HOPS).toBe("1");
    expect(e.PUBLIC_BASE_URL).toMatch(/^https:\/\/[^/]+\.invalid$/);
    expect((t.services.app.ports ?? []).some((p) => p.host_ip === NAS_IP)).toBe(false);
  });
});

describe("NAS 의 문서 (deploy/nas/README-ko.md · TUNNEL.md)", () => {
  const readme = readFileSync(path.join(nasDir, "README-ko.md"), "utf8");
  // 공개할 때 대표님이 할 일은 TUNNEL.md 한 곳에 (README-ko 4장은 그리로 가리킨다)
  const tunnelDoc = readFileSync(path.join(root, "TUNNEL.md"), "utf8");
  it("NAS 기종·사내 주소·amd64, 공개 도메인 없음", () => {
    expect(readme).toContain("DXP4800 Plus");
    expect(readme).toContain(`http://${NAS_IP}:3330`);
    expect(readme).toContain("linux/amd64");
    expect(readme).not.toContain("linux/arm64");
  });
  it("백업은 클린케어 전용 공유 폴더 \\\\10.10.10.3\\CleanCareClaening 에만 (다른 공유 폴더는 적지 않는다)", () => {
    expect(readme).toContain("\\\\10.10.10.3\\CleanCareClaening");
    const shares = [...readme.matchAll(/\\\\10\.10\.10\.3\\([^\s`\\)]+)/g)].map((m) => m[1]);
    expect(new Set(shares)).toEqual(new Set(["CleanCareClaening"]));
  });
  it("공개 도메인이 없으면 카카오톡에서 손님이 신청서 링크를 열 수 없다는 주의", () => {
    expect(readme).toMatch(/카카오톡/);
    expect(readme).toMatch(/공개 도메인/);
    expect(readme).toMatch(/열 수 없/);
  });
  it("ADMIN_COOKIE_SECURE: 관리 화면은 공개한 뒤에도 사내 http 에서만 → false 그대로", () => {
    expect(readme).toContain("ADMIN_COOKIE_SECURE");
    expect(readme).not.toMatch(/공개할 때는[^\n]*true/);
  });

  it("README-ko 4장은 TUNNEL.md 를 가리킨다 (옛 compose.public.yml·CLOUDFLARE_TUNNEL_TOKEN 은 어디에도 없다)", () => {
    const sec = readme.slice(readme.indexOf("## 4."), readme.indexOf("## 5."));
    expect(sec).toContain("TUNNEL.md");
    expect(sec).toContain("--profile tunnel");
    for (const t of [readme, tunnelDoc]) expect(t).not.toContain("compose.public.yml");
    expect(readme).not.toContain("CLOUDFLARE_TUNNEL_TOKEN");
    // REVIEW-tunnel L3: TUNNEL.md 는 .env 에 남은 옛 줄을 "비워 둔다" 고만 말한다 (토큰을 적게 하지 않는다)
    const old = tunnelDoc.split("\n").filter((l) => l.includes("CLOUDFLARE_TUNNEL_TOKEN"));
    expect(old).toHaveLength(1);
    expect(old[0]).toMatch(/비워 둡니다/);
  });

  it("TUNNEL.md: 대표님이 할 일은 두 가지만 (토큰 파일을 NAS 에 · 오픈빌더). 터널·DNS 는 작업자, 다른 터널의 컨테이너는 건드리지 않는다", () => {
    const owner = tunnelDoc.slice(tunnelDoc.indexOf("## 대표님이 할 일"), tunnelDoc.indexOf("## 작업자가 할 일"));
    expect(owner.match(/^### /gm) ?? []).toHaveLength(2);
    expect(owner).toContain("secrets-tunnel/cloudflared-token");
    expect(owner).toMatch(/오픈빌더/);
    expect(owner).toContain("x-cleancare-skill-secret");
    expect(owner).not.toMatch(/Create a tunnel|DNS|docker compose --profile/);
    expect(tunnelDoc).toContain("nas-chatbot-cloudflared-existing");
    expect(tunnelDoc).toMatch(/터널 `cleancare`/);
    const sec = tunnelDoc;
    expect(sec).toMatch(/도메인/);
    expect(sec).toContain("secrets-tunnel/cloudflared-token");
    expect(sec).toContain("PUBLIC_BASE_URL");
    expect(sec).toContain("--profile tunnel");
    expect(sec).not.toContain("compose.public.yml");
    expect(sec).toContain(".env");
    expect(sec).toContain("cleancare-app:3331");
    expect(sec).toContain("/api/kakao/skill");
    expect(sec).toMatch(/\/admin[^\n]*404/);
    // 대시보드에 넣는 경로 규칙은 저장소의 ingress 와 같은 글자
    expect(sec).toContain(INGRESS_PATH);
  });

  it("REVIEW-public L4: TUNNEL.md 에 손님마다 따로 세는지 진짜로 확인하는 단계 (휴대폰 두 대, 6번째에 막히고 다른 휴대폰은 됨)", () => {
    const sec = tunnelDoc;
    expect(sec).toMatch(/휴대폰 두 대/);
    expect(sec).toMatch(/6번째/);
    expect(sec).toMatch(/짧은 시간에 신청이 너무 많습니다/);
    expect(sec).toContain("PUBLIC_PROXY_HOPS");
  });

  it("REVIEW-public L6: TUNNEL.md 에 NAS 의 Docker 판(28 이상)을 확인하는 한 줄", () => {
    const sec = tunnelDoc;
    expect(sec).toMatch(/docker version/);
    expect(sec).toMatch(/28/);
  });
});

// Tunnel 의 ingress (deploy/nas/cloudflared/ingress.yml): 손님의 길만 app 의 공개 입구로, 마지막은 404
const ingressFile = path.join(nasDir, "cloudflared", "ingress.yml");
const ingressText = readFileSync(ingressFile, "utf8");
const INGRESS_PATH = (ingressText.match(/^\s*path:\s*'([^']+)'\s*$/m) ?? [])[1] ?? "(없음)";

describe("Tunnel 의 ingress (deploy/nas/cloudflared/ingress.yml)", () => {
  const rules = [...ingressText.matchAll(/^\s*-\s+(hostname|service):/gm)].length;
  it("규칙은 둘: 공개 호스트 + 손님의 길 → http://cleancare-app:3331, 마지막은 http_status:404", () => {
    expect(rules).toBe(2);
    expect(ingressText).toMatch(/hostname:\s*"?\$\{?PUBLIC_HOSTNAME|hostname:\s*apply\./);
    expect(ingressText).toMatch(/service:\s*http:\/\/cleancare-app:3331\s*$/m);
    const services = [...ingressText.matchAll(/service:\s*(\S+)/g)].map((m) => m[1]);
    expect(services.at(-1)).toBe("http_status:404");
    expect(services).not.toContain("http://cleancare-app:3330");
  });
  it("경로 규칙의 글자 = app 의 STATIC_PATTERN 으로 만든 것 (한 곳에서만 고친다)", async () => {
    const { STATIC_PATTERN } = await import("../src/lib/public-entry.mjs");
    expect(INGRESS_PATH).toBe(`^/((apply|my|api/kakao/(skill|account))|${STATIC_PATTERN})?$`);
  });
  it("경로 규칙: 손님의 길은 맞고, 관리 화면·그 밖은 맞지 않는다 (app 의 isPublicPath 와 같은 답)", async () => {
    const { isPublicPath } = await import("../src/lib/public-entry.mjs");
    const re = new RegExp(INGRESS_PATH);
    const open = [
      "/", "/apply", "/my", "/api/kakao/skill", "/_next/static/chunks/app.js", "/_next/static/css/a.css",
      "/_next/static/chunks/app/apply/page-f6ca.js", "/_next/static/chunks/app/my/page-b0f8.js", "/_next/static/chunks/app/_not-found/page-1.js",
      "/_next/static/chunks/app/layout-6e96.js", "/_next/static/chunks/app/page-7565.js", "/_next/static/media/f-1.woff2",
      "/_next/static/n1QQ6_EIyoC8_ggM79x4u/_buildManifest.js",
    ];
    const closed = [
      "/admin", "/admin/", "/admin/login", "/admin/calendar", "/admin/x/y", "/applyx", "/my/x", "/api/kakao", "/api/other", "/_next/image", "/favicon.ico", "/x/apply",
      // REVIEW-public L5: 관리 화면의 chunk (관리 액션 ID 가 들어 있다)
      "/_next/static/chunks/app/admin/login/page-630f.js", "/_next/static/chunks/app/admin/[id]/page-c743.js", "/_next/static/chunks/app/admin/page-1.js",
      "/_next/static/chunks/app/api/kakao/skill/route-1.js", "/_next/static/chunks/pages/_app-1.js", "/_next/static/chunks/app/admin",
      "/admin/_next/static/x.js", "/_next/static/x/admin.js",
    ];
    for (const p of open) expect([p, re.test(p), isPublicPath(p)]).toEqual([p, true, true]);
    for (const p of closed) expect([p, re.test(p), isPublicPath(p)]).toEqual([p, false, false]);
  });
});
