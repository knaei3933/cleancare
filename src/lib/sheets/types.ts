/**
 * 스프레드시트 연결 口(인터페이스). 한 장의 시트(탭)를 칸의 글자로만 다룬다.
 * - read : 시트의 값 전부. 1행 = 머리글. 빈 칸은 "" (행마다 길이가 다를 수 있다)
 * - write: 행 번호(1부터)·열 번호(0 = A)에서 오른쪽으로 덮어쓴다. 값은 글자 그대로(RAW) — 수식으로 읽히지 않는다
 */
export interface SheetsClient {
  read(): Promise<string[][]>;
  write(cells: { row: number; col: number; values: string[] }[]): Promise<void>;
}

export class SheetsUnavailableError extends Error {
  constructor(public readonly code: string) {
    super(`sheets unavailable: ${code}`);
  }
}

/** 테스트·개발용 가짜 시트 (메모리). 칸을 직접 고쳐 "대표가 시트에서 고침"을 흉내 낸다 */
export class FakeSheetsClient implements SheetsClient {
  grid: string[][] = [];
  reads = 0;
  writes = 0;
  failNext: string | null = null;

  async read(): Promise<string[][]> {
    this.reads++;
    if (this.failNext) {
      const c = this.failNext;
      this.failNext = null;
      throw new SheetsUnavailableError(c);
    }
    return this.grid.map((r) => [...r]);
  }

  async write(cells: { row: number; col: number; values: string[] }[]): Promise<void> {
    if (cells.length === 0) return;
    this.writes++;
    for (const { row, col, values } of cells) {
      while (this.grid.length < row) this.grid.push([]);
      const r = this.grid[row - 1];
      while (r.length < col) r.push("");
      values.forEach((v, i) => (r[col + i] = v));
    }
  }

  /** 머리글 이름으로 칸 하나를 고친다 (대표의 손 편집) */
  edit(id: string, header: string, value: string): void {
    const col = this.grid[0].indexOf(header);
    const idCol = this.grid[0].indexOf("신청 ID");
    const row = this.grid.findIndex((r) => r[idCol] === id);
    if (col < 0 || row < 0) throw new Error(`no cell ${header} for ${id}`);
    while (this.grid[row].length <= col) this.grid[row].push("");
    this.grid[row][col] = value;
  }

  cell(id: string, header: string): string {
    const col = this.grid[0].indexOf(header);
    const idCol = this.grid[0].indexOf("신청 ID");
    const row = this.grid.find((r) => r[idCol] === id);
    return row?.[col] ?? "";
  }
}
