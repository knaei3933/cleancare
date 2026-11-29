import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * NAS(UGREEN) 용 compose (deploy/nas) 의 약속을 `docker compose config` 로 풀어서 확인한다.
 * - 이름·네트워크·볼륨은 cleancare- 로 시작 (NAS 의 다른 컨테이너와 부딪치지 않게)
 * - 호스트로 여는 포트는 없음 (공개는 Cloudflare Tunnel). 시험용 덧씌우기도 127.0.0.1 만
 * - 보관 기간 기본 5년 (1825일), TRUSTED_PROXY_HOPS=1 (cloudflared 1단), 포트 3330
 * 이 테스트는 docker CLI 가 필요하다 (.env 는 읽지 않는다: 빈 --env-file 을 준다).
 */
const root = path.resolve(import.meta.dirname, "..");
const nasDir = path.join(root, "deploy", "nas");
const composeFile = path.join(nasDir, "docker-compose.yml");
const localTestFile = path.join(nasDir, "compose.local-test.yml");
const tmp = mkdtempSync(path.join(tmpdir(), "cleancare-nas-compose-"));
const emptyEnv = path.join(tmp, "empty.env");
writeFileSync(emptyEnv, "");
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const REQUIRED = {
  POSTGRES_PASSWORD: "dummy-pg",
  ADMIN_USERNAME: "dummy-owner",
  ADMIN_PASSWORD_HASH: "dummy-hash",
  CLOUDFLARE_TUNNEL_TOKEN: "dummy-token",
};

type Svc = {
  container_name?: string;
  image?: string;
  environment?: Record<string, string>;
  ports?: { host_ip?: string; published?: string; target: number }[];
  networks?: Record<string, unknown>;
  command?: string[];
  profiles?: string[];
};
type Config = {
  name: string;
  services: Record<string, Svc>;
  networks?: Record<string, { name: string; internal?: boolean }>;
  volumes?: Record<string, { name: string }>;
};

function config(extraEnv: Record<string, string> = {}, files = [composeFile]): Config {
  const args = ["compose", "--env-file", emptyEnv, ...files.flatMap((f) => ["-f", f]), "config", "--format", "json"];
  const out = execFileSync("docker", args, {
    cwd: tmp,
    env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? tmp, ...REQUIRED, ...extraEnv },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out) as Config;
}

describe("NAS compose (deploy/nas/docker-compose.yml)", () => {
  const c = config();

  it("app · postgres · backup · cloudflared 가 있고, Caddy 는 없다", () => {
    expect(Object.keys(c.services).sort()).toEqual(["app", "backup", "cloudflared", "postgres"]);
  });

  it("프로젝트·컨테이너·네트워크·볼륨 이름이 모두 cleancare- 로 시작", () => {
    expect(c.name).toMatch(/^cleancare-/);
    for (const [k, s] of Object.entries(c.services)) expect(s.container_name, k).toMatch(/^cleancare-/);
    expect(Object.keys(c.networks ?? {}).length).toBeGreaterThan(0);
    for (const n of Object.values(c.networks ?? {})) expect(n.name).toMatch(/^cleancare-/);
    expect(Object.keys(c.volumes ?? {}).length).toBeGreaterThan(0);
    for (const v of Object.values(c.volumes ?? {})) expect(v.name).toMatch(/^cleancare-/);
  });

  it("호스트로 여는 포트가 하나도 없다 (공개는 Cloudflare Tunnel 만)", () => {
    for (const [k, s] of Object.entries(c.services)) expect(s.ports ?? [], k).toEqual([]);
  });

  it("DB 네트워크는 internal (밖으로 나가지 못함), cloudflared 는 DB 네트워크에 없다", () => {
    const nets = c.networks ?? {};
    const pgNets = Object.keys(c.services.postgres.networks ?? {});
    expect(pgNets.length).toBe(1);
    expect(nets[pgNets[0]].internal).toBe(true);
    expect(Object.keys(c.services.cloudflared.networks ?? {})).not.toContain(pgNets[0]);
    expect(Object.keys(c.services.backup.networks ?? {})).toEqual(pgNets);
  });

  it("app: 포트 3330, TRUSTED_PROXY_HOPS=1 (cloudflared 1단), 보관 기간 기본 5년 = 1825일", () => {
    const e = c.services.app.environment ?? {};
    expect(e.PORT).toBe("3330");
    expect(e.TRUSTED_PROXY_HOPS).toBe("1");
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

  it("cloudflared: 토큰은 환경 변수 이름으로만 (파일에 값이 없다), 앱 쪽 네트워크에 있다", () => {
    const cf = c.services.cloudflared;
    expect(cf.image).toMatch(/^cloudflare\/cloudflared:\d{4}\.\d+\.\d+$/);
    expect(cf.command).toEqual(["tunnel", "--no-autoupdate", "run"]);
    expect(cf.environment?.TUNNEL_TOKEN).toBe(REQUIRED.CLOUDFLARE_TUNNEL_TOKEN);
    const text = readFileSync(composeFile, "utf8");
    expect(text).toContain("${CLOUDFLARE_TUNNEL_TOKEN:?");
    const appNets = Object.keys(c.services.app.networks ?? {});
    expect(Object.keys(cf.networks ?? {}).some((n) => appNets.includes(n))).toBe(true);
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
    const secretName = (n: string) => n.split("_").some((p) => ["PASSWORD", "TOKEN", "HASH", "SECRET", "KEY"].includes(p));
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
    const OPTIONAL = new Set(["KAKAO_SKILL_SECRET", "LLM_API_KEY"]);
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

  it("호스트 네트워크·포트 공개를 쓰지 않는다 (본문에 ports·network_mode·privileged 없음)", () => {
    const text = readFileSync(composeFile, "utf8");
    expect(text).not.toMatch(/^\s*(ports|network_mode|privileged)\s*:/m);
    for (const [k, s] of Object.entries(c.services)) expect((s as { network_mode?: string }).network_mode, k).toBeUndefined();
  });

  it("모두 unless-stopped 로 다시 뜨고, postgres·app 은 healthcheck 가 있다", () => {
    for (const [k, s] of Object.entries(c.services)) expect((s as { restart?: string }).restart, k).toBe("unless-stopped");
    const hc = (c.services.postgres as { healthcheck?: { test?: string[] } }).healthcheck?.test ?? [];
    expect(hc.join(" ")).toContain("pg_isready");
    expect(readFileSync(path.join(root, "Dockerfile"), "utf8")).toMatch(/^HEALTHCHECK .*\n\s+CMD .*\/admin\/login/m);
  });

  it(".env.example 에 compose 가 읽는 이름이 모두 있고, 값은 비어 있다", () => {
    const names = new Set([...readFileSync(composeFile, "utf8").matchAll(/\$\{([A-Z_][A-Z0-9_]*)/g)].map((m) => m[1]));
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
  it("cloudflared 는 시험에서 띄우지 않는다 (토큰 없음), 대신 가짜 edge 가 있다", () => {
    // profile "tunnel" 이라 기본 config/up 에서 빠진다
    expect(t.services.cloudflared).toBeUndefined();
    expect(Object.keys(config({}, [composeFile]).services)).toContain("cloudflared");
    expect(t.services.fakeedge.container_name).toMatch(/^cleancare-/);
  });
});
