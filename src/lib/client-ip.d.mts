export function parseHops(raw: string | undefined): number;
export function pickClientIp(xff: string | string[] | undefined, socketAddr: string | undefined, hops: number): string;
export function sourceKey(ip: string): string;
export function clientKey(xff: string | string[] | undefined, socketAddr: string | undefined, hops: number): string;
