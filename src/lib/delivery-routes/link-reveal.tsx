"use client";

import { useRef, useState } from "react";

/** 발행 직후만 URL 을 크게 보여 준다. 서버에는 해시만 저장되고, 다시 읽으면 이 화면도 사라진다. */
export function DriverLinkReveal({ url }: { url: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    const el = ref.current;
    let ok = false;
    if (el) {
      el.focus();
      el.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
    }
    if (!ok && navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(url);
        ok = true;
      } catch {
        ok = false;
      }
    }
    setCopied(ok);
  };

  return (
    <div className="driver-url-reveal" role="status" aria-live="polite">
      <p className="driver-url-title">이 URL 은 지금만 표시됩니다</p>
      <input ref={ref} className="driver-url-field" readOnly value={url} aria-label="드라이버 링크 URL" onFocus={(e) => e.currentTarget.select()} />
      <div className="driver-url-actions">
        <button type="button" onClick={() => void copy()}>
          {copied ? "복사했습니다 ✓" : "URL 복사"}
        </button>
        <a className="driver-url-open" href={url} target="_blank" rel="noreferrer">
          열기
        </a>
      </div>
      <p className="driver-url-note">페이지를 다시 읽으면 복사할 수 없습니다. 지금 복사해 주세요.</p>
    </div>
  );
}
