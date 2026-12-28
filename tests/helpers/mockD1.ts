import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";

const MIGRATIONS_DIR = path.resolve(import.meta.dir, "../../worker/migrations");

function loadAllMigrationsSql(): string[] {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
  return files.map((file) => fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
}

const MIGRATION_SQL_LIST = loadAllMigrationsSql();

function normalizeParam(value: unknown): unknown {
  if (value === undefined) {
    return null;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value) && !(value instanceof Uint8Array)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return value;
}

class MockD1PreparedStatement implements D1PreparedStatement {
  private readonly sqlite: Database;
  private readonly sql: string;
  private readonly boundValues: unknown[];

  constructor(sqlite: Database, sql: string, boundValues: unknown[] = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.boundValues = boundValues;
  }

  public bind(...values: unknown[]): D1PreparedStatement {
    return new MockD1PreparedStatement(
      this.sqlite,
      this.sql,
      values.map(normalizeParam),
    );
  }

  public async first<T = unknown>(colName?: string): Promise<T | null> {
    const stmt = this.sqlite.query(this.sql);
    const row = stmt.get(...(this.boundValues as never[])) as Record<string, unknown> | null;
    if (!row) {
      return null;
    }
    if (colName !== undefined) {
      return ((row[colName] as T) ?? null);
    }
    return row as T;
  }

  public async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.sqlite.query(this.sql);
    const info = stmt.run(...(this.boundValues as never[]));
    return {
      results: [],
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: 0,
        rows_written: info.changes,
        last_row_id: Number(info.lastInsertRowid ?? 0),
        changed_db: info.changes > 0,
        changes: info.changes,
      },
    };
  }

  public async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.sqlite.query(this.sql);
    const rows = stmt.all(...(this.boundValues as never[])) as T[];
    return {
      results: rows,
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: rows.length,
        rows_written: 0,
        last_row_id: 0,
        changed_db: false,
        changes: 0,
      },
    };
  }

  public async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const stmt = this.sqlite.query(this.sql);
    const values = stmt.values(...(this.boundValues as never[])) as unknown as T[];
    if (options?.columnNames) {
      const cols = stmt.columnNames as unknown as T;
      return [cols, ...values];
    }
    return values;
  }

  public executeSync(): D1Result<Record<string, unknown>> {
    const trimmed = this.sql.trim().toUpperCase();
    const stmt = this.sqlite.query(this.sql);
    if (trimmed.startsWith("SELECT") || trimmed.startsWith("RETURNING")) {
      const rows = stmt.all(...(this.boundValues as never[])) as Record<string, unknown>[];
      return {
        results: rows,
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: rows.length,
          rows_written: 0,
          last_row_id: 0,
          changed_db: false,
          changes: 0,
        },
      };
    }
    const info = stmt.run(...(this.boundValues as never[]));
    return {
      results: [],
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: 0,
        rows_written: info.changes,
        last_row_id: Number(info.lastInsertRowid ?? 0),
        changed_db: info.changes > 0,
        changes: info.changes,
      },
    };
  }
}

export interface MockD1Harness {
  db: D1Database;
  sqlite: Database;
  close: () => void;
}

export function createMockD1(): MockD1Harness {
  const sqlite = new Database(":memory:");
  for (const sql of MIGRATION_SQL_LIST) {
    sqlite.exec(sql);
  }

  const db: D1Database = {
    prepare(query: string): D1PreparedStatement {
      return new MockD1PreparedStatement(sqlite, query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const tx = sqlite.transaction((stmts: D1PreparedStatement[]) => {
        const out: D1Result<T>[] = [];
        for (const s of stmts) {
          const internal = s as unknown as MockD1PreparedStatement;
          out.push(internal.executeSync() as unknown as D1Result<T>);
        }
        return out;
      });
      return tx(statements);
    },
    async exec(query: string): Promise<D1ExecResult> {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
    withSession(): D1DatabaseSession {
      throw new Error("Not needed in unit tests");
    },
  };

  return {
    db,
    sqlite,
    close: () => sqlite.close(),
  };
}
