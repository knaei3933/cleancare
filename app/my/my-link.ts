export type MyLinkKey = { kind: "t" | "v"; value: string };
type HashWindow = {
  location: { hash: string };
  addEventListener(type: "hashchange", listener: () => void): unknown;
  removeEventListener(type: "hashchange", listener: () => void): unknown;
};

/** #t=<원래 링크> 또는 #v=<보기 링크 (카카오·안내 문구)> */
export function parseMyKey(hash: string): MyLinkKey {
  const t = /(?:^|[#&])t=([A-Za-z0-9_-]+)/.exec(hash);
  if (t) return { kind: "t", value: t[1] };
  const v = /(?:^|[#&])v=([A-Za-z0-9_.-]+)/.exec(hash);
  return v ? { kind: "v", value: v[1] } : { kind: "t", value: "" };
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
