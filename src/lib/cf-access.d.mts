import type { BlockList } from "node:net";
import type { IncomingHttpHeaders } from "node:http";
export type AccessConfig = { teamDomain: string; issuer: string; aud: string; lan: BlockList };
export const DEFAULT_LAN_CIDRS: string;
export const JWT_HEADER: "cf-access-jwt-assertion";
export function accessConfigFromEnv(env: Record<string, string | undefined>): AccessConfig | null;
export function lanFromEnv(env: Record<string, string | undefined>): BlockList;
export function isLanSocket(lan: BlockList, addr: string | undefined): boolean;
export function hasCloudflareHeaders(h: IncomingHttpHeaders): boolean;
export function makeAccessVerifier(
  cfg: { teamDomain: string; issuer: string; aud: string },
  opts?: { fetchImpl?: typeof fetch; now?: () => number },
): (token: unknown) => Promise<{ ok: true } | { ok: false; reason: string }>;
