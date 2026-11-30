/**
 * 공개(Tunnel)할 때 바꿀 수 있는 보내기 횟수 제한. 적지 않으면 지금까지와 같다.
 * - SUBMIT_LIMIT_MAX · SUBMIT_LIMIT_WINDOW_MINUTES : 신청서. 같은 곳(IP)에서 몇 분 동안 몇 번 (기본은 config/intake-options.json)
 * - KAKAO_RATE_PER_USER_PER_MINUTE : 카카오 스킬. 손님(카카오 사용자 키) 1명당 1분에 (기본 6)
 * - KAKAO_RATE_TOTAL_PER_MINUTE    : 카카오 스킬. 모두 합쳐 1분에 (기본 60. 사용자 키를 바꿔 가며 AI 를 붙잡지 못하게)
 * - KAKAO_AUTH_FAIL_PER_10_MINUTES : 카카오 스킬. 비밀이 틀린 요청을 같은 곳(IP)에서 10분에 (기본 10. 넘으면 비교도 하지 않고 429)
 * 정수가 아니거나 범위 밖이면 시작을 멈춘다 (값은 메시지에 넣지 않는다).
 */
type Env = Record<string, string | undefined>;

export const KAKAO_PER_USER_DEFAULT = 6;
export const KAKAO_TOTAL_DEFAULT = 60;
export const KAKAO_AUTH_FAIL_DEFAULT = 10;

function intOrNull(env: Env, name: string, min: number, max: number): number | null {
  const v = env[name]?.trim() ?? "";
  if (v === "") return null;
  if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max) throw new Error(`${name} 는 ${min}~${max} 의 정수로 적습니다`);
  return Number(v);
}

export type RateSettings = {
  submit: { max: number | null; windowMinutes: number | null };
  kakaoPerUserPerMinute: number;
  kakaoTotalPerMinute: number;
  kakaoAuthFailPer10Minutes: number;
};

export function rateSettingsFromEnv(env: Env = process.env): RateSettings {
  return {
    submit: { max: intOrNull(env, "SUBMIT_LIMIT_MAX", 1, 1000), windowMinutes: intOrNull(env, "SUBMIT_LIMIT_WINDOW_MINUTES", 1, 1440) },
    kakaoPerUserPerMinute: intOrNull(env, "KAKAO_RATE_PER_USER_PER_MINUTE", 1, 1000) ?? KAKAO_PER_USER_DEFAULT,
    kakaoTotalPerMinute: intOrNull(env, "KAKAO_RATE_TOTAL_PER_MINUTE", 1, 10_000) ?? KAKAO_TOTAL_DEFAULT,
    kakaoAuthFailPer10Minutes: intOrNull(env, "KAKAO_AUTH_FAIL_PER_10_MINUTES", 1, 1000) ?? KAKAO_AUTH_FAIL_DEFAULT,
  };
}

/** 신청서의 제한에 환경 변수를 덧씌운다 (적은 것만) */
export function withSubmitLimit<T extends { submitLimit: { max: number; windowMinutes: number } }>(opts: T, env: Env = process.env): T {
  const s = rateSettingsFromEnv(env).submit;
  return { ...opts, submitLimit: { max: s.max ?? opts.submitLimit.max, windowMinutes: s.windowMinutes ?? opts.submitLimit.windowMinutes } };
}
