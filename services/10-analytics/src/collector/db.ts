// Database helpers for the collector. Each statement is its own short transaction: no transaction is ever open
// across a Graph call (DSQL allows 5 minutes and 3,000 rows per transaction).
export interface Db {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}

/** Multi-row INSERT in chunks. Table, columns and conflict clause are code constants, never user input. */
export async function insertMany(db: Db, table: string, cols: string[], rows: unknown[][], conflict = 'ON CONFLICT DO NOTHING', chunk = 200): Promise<void> {
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const params: unknown[] = [];
    const values = part.map((r) => `(${r.map((v) => { params.push(v); return `$${params.length}`; }).join(',')})`);
    await db.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${values.join(',')} ${conflict}`, params);
  }
}
