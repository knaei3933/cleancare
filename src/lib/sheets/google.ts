import { SheetsUnavailableError, type SheetsClient } from "./types";

/**
 * Google Sheets API v4 로 한 장의 시트(탭)를 읽고 쓴다.
 * - 시트는 gid(sheetId, URL 의 #gid=)로 고른다. 이름은 처음에 spreadsheets.get 으로 찾는다 (대표가 이름을 바꿔도 따라간다).
 * - 읽기: values.get (FORMATTED_VALUE, 보이는 글자 그대로)
 * - 쓰기: values.batchUpdate (valueInputOption=RAW → "=..." 같은 값도 수식이 아니라 글자로 들어간다)
 * - 행·열이 모자라면 appendDimension 으로 늘린 뒤 쓴다.
 * 오류: SheetsUnavailableError("SHEETS_<상태>" | "SHEETS_NETWORK" | "SHEETS_AUTH" | "SHEETS_NO_TAB") — 내용·토큰은 넣지 않는다.
 */
const API = "https://sheets.googleapis.com/v4/spreadsheets";
export const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

type Fetch = typeof fetch;
type Grid = { title: string; rowCount: number; columnCount: number };

export class GoogleSheetsClient implements SheetsClient {
  private readonly fetch: Fetch;

  constructor(
    private readonly cfg: {
      spreadsheetId: string;
      sheetGid: number;
      getAccessToken: (opts?: { refresh?: boolean }) => Promise<string>;
      fetch?: Fetch;
    },
  ) {
    this.fetch = cfg.fetch ?? fetch;
  }

  async read(): Promise<string[][]> {
    const g = await this.grid();
    const res = await this.call("GET", `/values/${encodeURIComponent(`'${quote(g.title)}'`)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`);
    const values = (res as { values?: unknown[][] }).values ?? [];
    return values.map((r) => r.map((c) => (c === null || c === undefined ? "" : String(c))));
  }

  async write(cells: { row: number; col: number; values: string[] }[]): Promise<void> {
    if (cells.length === 0) return;
    const g = await this.grid();
    const needRows = Math.max(...cells.map((r) => r.row));
    const needCols = Math.max(...cells.map((r) => r.col + r.values.length));
    const grow: unknown[] = [];
    if (needRows > g.rowCount) grow.push({ appendDimension: { sheetId: this.cfg.sheetGid, dimension: "ROWS", length: needRows - g.rowCount + 50 } });
    if (needCols > g.columnCount) grow.push({ appendDimension: { sheetId: this.cfg.sheetGid, dimension: "COLUMNS", length: needCols - g.columnCount } });
    if (grow.length > 0) await this.call("POST", ":batchUpdate", { requests: grow });
    await this.call("POST", "/values:batchUpdate", {
      valueInputOption: "RAW",
      data: cells.map((r) => ({ range: `'${quote(g.title)}'!${colName(r.col)}${r.row}`, majorDimension: "ROWS", values: [r.values] })),
    });
  }

  /** 시트 이름과 크기 (매번 읽는다: 대표가 이름·크기를 바꿀 수 있으므로. 동기화 1회에 1~2번) */
  private async grid(): Promise<Grid> {
    const res = (await this.call("GET", "?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))")) as {
      sheets?: { properties?: { sheetId?: number; title?: string; gridProperties?: { rowCount?: number; columnCount?: number } } }[];
    };
    const p = res.sheets?.map((s) => s.properties).find((x) => (x?.sheetId ?? 0) === this.cfg.sheetGid);
    if (!p?.title) throw new SheetsUnavailableError("SHEETS_NO_TAB");
    return { title: p.title, rowCount: p.gridProperties?.rowCount ?? 0, columnCount: p.gridProperties?.columnCount ?? 0 };
  }

  /** 401 이면 토큰을 새로 받아 한 번만 더 */
  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const first = await this.send(method, path, body, false);
    if (first.status !== 401) return this.result(first);
    return this.result(await this.send(method, path, body, true));
  }

  private async result(r: { status: number; ok: boolean; json: unknown }): Promise<unknown> {
    if (!r.ok) throw new SheetsUnavailableError(`SHEETS_${r.status}`);
    return r.json;
  }

  private async send(method: string, path: string, body: unknown, refresh: boolean): Promise<{ status: number; ok: boolean; json: unknown }> {
    let token: string;
    try {
      token = await this.cfg.getAccessToken(refresh ? { refresh: true } : undefined);
    } catch {
      throw new SheetsUnavailableError("SHEETS_AUTH");
    }
    let res: Response;
    try {
      res = await this.fetch(`${API}/${encodeURIComponent(this.cfg.spreadsheetId)}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new SheetsUnavailableError("SHEETS_NETWORK");
    }
    if (!res.ok) {
      // 오류 본문은 읽어서 버린다 (시트의 내용이 섞일 수 있으므로 기록하지 않는다)
      await res.arrayBuffer().catch(() => undefined);
      return { status: res.status, ok: false, json: null };
    }
    return { status: res.status, ok: true, json: await res.json().catch(() => ({})) };
  }
}

/** 0 → A, 25 → Z, 26 → AA */
export function colName(i: number): string {
  let n = i + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** 시트 이름 안의 ' 는 '' 로 */
function quote(title: string): string {
  return title.replace(/'/g, "''");
}
