// The types of `check-bundle-budget.mjs` for the TypeScript files that import it (`src/test/bundle-budget.test.ts`). The script stays
// plain JavaScript because `vite build` runs it with Node as it is.

export declare const LIMITS: {
  readonly initialJs: number;
  readonly allJs: number;
  readonly terminalJs: number;
  readonly terminalGpuJs: number;
  readonly layoutJs: number;
  readonly css: number;
};

export declare const TERMINAL_ENTRIES: readonly string[];
export declare const XTERM_MARKER: string;
export declare const GPU_KEY: string;
export declare const WEBGL_MARKER: string;
export declare const LAYOUT_ENTRIES: readonly string[];
export declare const SPLITTER_MARKER: string;

export interface BudgetRow {
  name: string;
  /** Gzipped bytes. */
  size: number;
  /** Gzipped bytes. */
  limit: number;
  ok: boolean;
  note?: string;
}

export interface BudgetResult {
  /** 0 within budget, 1 over budget or malformed output, 2 when there is no manifest. */
  exitCode: 0 | 1 | 2;
  rows: BudgetRow[];
  problems: string[];
}

export declare function auditHtml(html: string): string[];
export declare function checkBudget(distDir: string): BudgetResult;
