"use client";

import { useActionState } from "react";
import { login } from "../actions";

export default function LoginPage() {
  const [state, action, pending] = useActionState(login, {});
  return (
    <main className="page narrow-page">
      <header className="masthead">
        <p className="brand">클린케어 관리</p>
        <h1>대표 로그인</h1>
      </header>
      <form action={action} className="form">
        {state.error && (
          <p className="banner banner-error" role="alert">
            {state.error}
          </p>
        )}
        <div className="field">
          <label htmlFor="username">아이디</label>
          <input id="username" name="username" autoComplete="username" required />
        </div>
        <div className="field">
          <label htmlFor="password">비밀번호</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />
        </div>
        <button type="submit" className="primary" disabled={pending}>
          {pending ? "확인 중…" : "로그인"}
        </button>
      </form>
    </main>
  );
}
