import "server-only";
import { PgBoss } from "pg-boss";

// pg-boss needs a plain Postgres-wire connection for its own schema/migrations
// and internal maintenance queries; Neon's *pooled* (PgBouncer transaction-mode)
// connection string used for DATABASE_URL is not safe for that, so this reads a
// separate, unpooled connection string. See README "pg-boss / QUEUE_DATABASE_URL".
if (!process.env.QUEUE_DATABASE_URL) {
  throw new Error(
    "QUEUE_DATABASE_URL is not set. Copy .env.example to .env.local and fill it in with Neon's direct " +
      "(non-pooled) connection string, distinct from the pooled DATABASE_URL."
  );
}

let bossPromise: Promise<PgBoss> | null = null;

/** Lazily-initialized singleton PgBoss instance, started on first use. */
export async function getBoss(): Promise<PgBoss> {
  if (!bossPromise) {
    bossPromise = (async () => {
      const boss = new PgBoss({ connectionString: process.env.QUEUE_DATABASE_URL });
      boss.on("error", (err: Error) => console.error("pg-boss error:", err));
      await boss.start();
      return boss;
    })();
  }
  return bossPromise;
}
