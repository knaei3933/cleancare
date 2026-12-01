import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccessConfig } from "./cf-access.mjs";
export const CLIENT_HEADER: "x-intake-client";
export const ENTRY_HEADER: "x-intake-entry";
export function entryConfig(env: Record<string, string | undefined>): {
  internal: { port: number; hops: number };
  public: { port: number; hops: number; hostname: string } | null;
  access: AccessConfig | null;
};
export function makeEntryHandler(
  handle: (req: IncomingMessage, res: ServerResponse) => unknown,
  opts: {
    kind: "internal" | "public";
    hops: number;
    publicCfg: { hostname: string; actionIds: Set<string> } | null;
    access?: { cfg: { lan: import("node:net").BlockList }; verify: (token: unknown) => Promise<{ ok: boolean; reason?: string }> } | null;
  },
): (req: IncomingMessage, res: ServerResponse) => void;
