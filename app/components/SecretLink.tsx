"use client";

import { useEffect, useState } from "react";

/** 비밀 링크: 토큰은 URL 의 # 뒤에 둔다 (# 뒤는 서버 로그·Referer 로 가지 않음). */
/** origin: 링크의 앞부분 (관리 화면에서 공개 주소를 줄 때). 없으면 지금 화면의 주소 */
export function SecretLink({ token, intro = true, origin: fixed }: { token: string; intro?: boolean; origin?: string | null }) {
  const [origin, setOrigin] = useState(fixed ?? "");
  const [copied, setCopied] = useState(false);
  useEffect(() => setOrigin(fixed ?? window.location.origin), [fixed]);
  const url = `${origin}/my#t=${token}`;
  return (
    <div className="secret">
      {intro && (
        <p>
          <strong>아래 링크를 꼭 저장해 두세요.</strong> 신청 내용 확인·변경·취소는 이 링크로만 할 수 있습니다. 다른 사람에게 보내지 마세요.
        </p>
      )}
      <div className="secret-row">
        <input readOnly value={url} aria-label="내 신청 링크" onFocus={(e) => e.currentTarget.select()} />
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard?.writeText(url).catch(() => {});
            setCopied(true);
          }}
        >
          {copied ? "복사했어요" : "링크 복사"}
        </button>
      </div>
    </div>
  );
}
