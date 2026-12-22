/**
 * A comparable picture of a Postgres schema: tables, columns (type,
 * nullability), enum values, unique constraints/indexes and foreign keys.
 * Used to compare the schema the migrations build with the one the models
 * describe (see migrations.int-spec.ts).
 */
import { Client } from 'pg';

export interface SchemaSnapshot {
  columns: Map<string, string>; // "table.column" -> "type null|not null"
  enums: Map<string, string[]>; // "table.column" -> values
  uniques: Set<string>; // "table(col1,col2)"
  foreignKeys: Set<string>; // "table.col -> ref.col"
}

export async function snapshotSchema(database: string): Promise<SchemaSnapshot> {
  const c = new Client({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || process.env.DB_USERNAME || 'postgres',
    password: process.env.DB_PASSWORD,
    database,
  });
  await c.connect();
  try {
    const cols = await c.query(`
      SELECT c.table_name, c.column_name, c.is_nullable,
             CASE WHEN c.data_type = 'USER-DEFINED' THEN 'enum'
                  WHEN c.data_type = 'character varying' THEN 'varchar'
                  WHEN c.data_type LIKE 'timestamp%' THEN 'timestamp'
                  ELSE c.data_type END AS type,
             c.udt_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_name = c.table_name AND t.table_schema = c.table_schema
      WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
        AND c.table_name <> 'SequelizeMeta'`);
    const enumVals = await c.query(`
      SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumlabel) AS labels
      FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid GROUP BY t.typname`);
    const labels = new Map<string, string[]>(enumVals.rows.map((r) => [r.typname, r.labels]));

    const columns = new Map<string, string>();
    const enums = new Map<string, string[]>();
    for (const r of cols.rows) {
      const key = `${r.table_name}.${r.column_name}`;
      columns.set(key, `${r.type} ${r.is_nullable === 'YES' ? 'null' : 'not null'}`);
      if (r.type === 'enum') enums.set(key, labels.get(r.udt_name) ?? []);
    }

    // Unique constraints and unique indexes alike (excluding primary keys);
    // partial indexes are marked with their predicate.
    const uq = await c.query(`
      SELECT t.relname AS table_name,
             array_agg(a.attname::text ORDER BY k.ord) AS cols,
             pg_get_expr(i.indpred, i.indrelid) AS pred
      FROM pg_index i
      JOIN pg_class t ON t.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
      CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE i.indisunique AND NOT i.indisprimary
      GROUP BY t.relname, i.indexrelid, i.indpred, i.indrelid`);
    const uniques = new Set<string>(
      uq.rows.map((r) => `${r.table_name}(${[...r.cols].sort().join(',')})${r.pred ? ` WHERE ${r.pred}` : ''}`),
    );

    const fk = await c.query(`
      SELECT tc.table_name, kcu.column_name, ccu.table_name AS ref_table, ccu.column_name AS ref_col
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`);
    const foreignKeys = new Set<string>(
      fk.rows.map((r) => `${r.table_name}.${r.column_name} -> ${r.ref_table}.${r.ref_col}`),
    );

    return { columns, enums, uniques, foreignKeys };
  } finally {
    await c.end();
  }
}

/**
 * Differences that make code that works on the model schema fail on the
 * migrated one (or the other way round). Returns readable lines.
 */
export function diffSchemas(models: SchemaSnapshot, migrated: SchemaSnapshot): string[] {
  const out: string[] = [];
  for (const [key, def] of models.columns) {
    const m = migrated.columns.get(key);
    if (!m) out.push(`missing column in migrations: ${key} (${def})`);
    else if (m.split(' ')[0] !== def.split(' ')[0]) out.push(`type differs: ${key} models=${def} migrations=${m}`);
    else if (m.endsWith('not null') && def.endsWith(' null') && !def.endsWith('not null'))
      out.push(`migrations NOT NULL but model allows null: ${key}`);
  }
  for (const [key, values] of models.enums) {
    const m = migrated.enums.get(key);
    if (!m) continue;
    const missing = values.filter((v) => !m.includes(v));
    if (missing.length) out.push(`enum values missing in migrations: ${key} [${missing.join(', ')}]`);
  }
  for (const u of migrated.uniques) {
    if (!models.uniques.has(u)) out.push(`unique only in migrations: ${u}`);
  }
  for (const u of models.uniques) {
    if (!migrated.uniques.has(u)) out.push(`unique only in models: ${u}`);
  }
  for (const f of models.foreignKeys) {
    if (!migrated.foreignKeys.has(f)) out.push(`foreign key only in models: ${f}`);
  }
  for (const f of migrated.foreignKeys) {
    if (!models.foreignKeys.has(f)) out.push(`foreign key only in migrations: ${f}`);
  }
  return out.sort();
}
