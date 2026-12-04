export type MyLinkKey = { kind: "t" | "v"; value: string; entry?: string };
type HashWindow = {
  location: { hash: string };
  addEventListener(type: "hashchange", listener: () => void): unknown;
  removeEventListener(type: "hashchange", listener: () => void): unknown;
};

/** #t=<원래 링크>, #v=<보기 링크>, #e=<봇이 내는 자동연결 토큰>. e 는 로그인과 함께만 쓴다 */
export function parseMyKey(hash: string): MyLinkKey {
  const e = /(?:^|[#&])e=(e\.[A-Za-z0-9_-]+\.[0-9a-z]+\.[A-Za-z0-9_-]+)(?:&|$)/.exec(hash);
  const t = /(?:^|[#&])t=([A-Za-z0-9_-]+)/.exec(hash);
  if (t) return { kind: "t", value: t[1], ...(e ? { entry: e[1] } : {}) };
  const v = /(?:^|[#&])v=([A-Za-z0-9_.-]+)/.exec(hash);
  if (v) return { kind: "v", value: v[1], ...(e ? { entry: e[1] } : {}) };
  return { kind: "t", value: "", ...(e ? { entry: e[1] } : {}) };
}

/** 지금 hash 를 바로 읽고, #t=·#v= 이 바뀌면 다시 읽는다. */
export function bindMyHashChanges(
  win: HashWindow,
  callback: (key: MyLinkKey) => void,
): () => void {
  const load = () => callback(parseMyKey(win.location.hash));
  load();
  win.addEventListener("hashchange", load);
  return () => win.removeEventListener("hashchange", load);
}
