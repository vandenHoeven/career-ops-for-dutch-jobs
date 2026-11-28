import type { DatabaseSync } from "node:sqlite";

const searchVersion = 2;
const columns = "title, company, location, summary, description";
const values = (row: string) => columns.split(", ").map(column => `${row}.${column}`).join(", ");

export function migrateJobSearch(db: DatabaseSync): void {
  const applied = db.prepare("SELECT 1 FROM schema_migrations WHERE version=?");
  if (applied.get(searchVersion)) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!applied.get(searchVersion)) {
      db.exec(`
        CREATE TABLE job_search_ids (search_id INTEGER PRIMARY KEY, job_id TEXT NOT NULL UNIQUE);
        INSERT INTO job_search_ids(job_id) SELECT id FROM jobs;

        CREATE VIEW job_search_content AS
          SELECT ids.search_id, ${values("jobs")}
          FROM job_search_ids ids JOIN jobs ON jobs.id=ids.job_id;
        CREATE VIRTUAL TABLE job_search_index USING fts5(${columns},
          content='job_search_content', content_rowid='search_id',
          tokenize='unicode61 remove_diacritics 2', prefix='2 3');
        INSERT INTO job_search_index(job_search_index) VALUES('rebuild');

        CREATE TRIGGER job_search_insert AFTER INSERT ON jobs BEGIN
          INSERT INTO job_search_ids(job_id) VALUES(new.id);
          INSERT INTO job_search_index(rowid, ${columns})
            SELECT search_id, ${values("new")} FROM job_search_ids WHERE job_id=new.id;
        END;
        CREATE TRIGGER job_search_update AFTER UPDATE OF ${columns} ON jobs
        WHEN old.title IS NOT new.title OR old.company IS NOT new.company OR old.location IS NOT new.location
          OR old.summary IS NOT new.summary OR old.description IS NOT new.description BEGIN
          INSERT INTO job_search_index(job_search_index, rowid, ${columns})
            SELECT 'delete', search_id, ${values("old")} FROM job_search_ids WHERE job_id=old.id;
          INSERT INTO job_search_index(rowid, ${columns})
            SELECT search_id, ${values("new")} FROM job_search_ids WHERE job_id=new.id;
        END;
        CREATE TRIGGER job_search_delete AFTER DELETE ON jobs BEGIN
          INSERT INTO job_search_index(job_search_index, rowid, ${columns})
            SELECT 'delete', search_id, ${values("old")} FROM job_search_ids WHERE job_id=old.id;
          DELETE FROM job_search_ids WHERE job_id=old.id;
        END;
      `);
      db.prepare("INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)")
        .run(searchVersion, new Date().toISOString());
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function jobSearchMatch(query?: string): string {
  const tokens = query?.normalize("NFKC").match(/[\p{L}\p{N}\p{M}]+/gu)?.filter(token => /[\p{L}\p{N}]/u.test(token)) ?? [];
  const last = tokens.length - 1;
  return tokens.map((token, index) => `"${token}"${index === last && token.length >= 2 ? "*" : ""}`).join(" AND ");
}

export function jobSearchJoin(match: string, relevance = false): string {
  if (!match) return "";
  const rank = relevance ? ", bm25(job_search_index, 8, 4, 3, 2, 1) search_rank" : "";
  return `JOIN (
    SELECT ids.job_id${rank} FROM job_search_index
    JOIN job_search_ids ids ON ids.search_id=job_search_index.rowid
    WHERE job_search_index MATCH ?
  ) search ON search.job_id=jobs.id`;
}
