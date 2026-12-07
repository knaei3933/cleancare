export function parsePublicHostname(raw: string | undefined): string | null;
export function parsePublicBaseUrl(raw: string | undefined): { origin: string; hostname: string } | null;
export function publicHostnameFromEnv(env: Record<string, string | undefined>): string | null;
export function isPublicPath(url: string): boolean;
export function publicGate(
  req: { method?: string; url?: string; host?: string; nextAction?: string | string[] },
  cfg: { hostname: string; actionIds: Set<string> },
): boolean;
export function customerActionIds(manifest: { node?: Record<string, { workers?: Record<string, unknown> }> }): Set<string>;
export function publicPathAllowed(req: { method?: string; url?: string; nextAction?: string | string[] }): boolean;
export function customerLinkOrigin(env: Record<string, string | undefined>): string | null;
export const STATIC_PATTERN: string;
export const KAKAO_NOTIFY_TUNNEL_PATH: string;
