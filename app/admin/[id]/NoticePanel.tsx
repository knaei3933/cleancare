"use client";

import { useRef, useState } from "react";

type Notice = { kind: string; title: string; text: string };

/**
 * 카톡 안내 문구: 단계마다 정해진 글을 '복사' 한 번으로. 대표가 고객의 카카오톡 1:1 채팅방에 붙인다.
 * 사내 http(10.10.10.3)는 Clipboard API 를 쓸 수 없으므로, 고른 글을 execCommand("copy") 로 먼저 (같은 누름 안에서),
 * 안 되면 Clipboard API, 그것도 안 되면 글을 골라 두고 "길게 눌러 복사" 를 알린다.
 */
export function NoticePanel({ notices }: { notices: Notice[] }) {
  if (notices.length === 0) return null;
  return (
    <section className="sheet notices" aria-labelledby="notice-title">
      <h2 id="notice-title">카톡 안내 문구</h2>
      <p className="hint">복사해서 고객의 카카오톡 1:1 채팅방에 붙여 주세요. 머리의 신청 번호로 방을 한 번 더 확인해 주세요.</p>
      {notices.map((n) => (
        <NoticeItem key={n.kind} n={n} />
      ))}
    </section>
  );
}

function NoticeItem({ n }: { n: Notice }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const copy = () => {
    const ta = ref.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(0, ta.value.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    if (ok) return setState("copied");
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(n.text).then(
        () => setState("copied"),
        () => setState("manual"),
      );
      return;
    }
    setState("manual");
  };
  return (
    <div className="notice">
      <div className="notice-head">
        <b>{n.title}</b>
        <button type="button" className="primary copy-btn" onClick={copy} aria-describedby={`nt-${n.kind}`}>
          {state === "copied" ? "복사했어요 ✓" : "복사"}
        </button>
      </div>
      <textarea id={`nt-${n.kind}`} ref={ref} readOnly value={n.text} rows={Math.min(12, n.text.split("\n").length + 1)} onFocus={(e) => e.currentTarget.select()} />
      {state === "manual" && (
        <p className="hint warn" role="status">
          이 브라우저는 자동 복사를 막았습니다. 글이 골라져 있으니 길게 눌러 &lsquo;복사&rsquo; 해 주세요.
        </p>
      )}
    </div>
  );
}
