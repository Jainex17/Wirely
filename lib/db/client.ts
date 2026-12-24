import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { logger } from "@/lib/logger";

// pg over TCP rather than @neondatabase/serverless: every route runs in the
// Node runtime, where a plain connection reaches both Neon and a local
// Postgres. The serverless driver only speaks Neon's WebSocket proxy protocol
// and cannot connect to a local database at all.

const parsePositiveInteger = (value: string | undefined, fallback: number) => {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
};

const poolConfig = {
  max: parsePositiveInteger(process.env.DB_POOL_MAX, 5),
  connectionTimeoutMillis: parsePositiveInteger(
    process.env.DB_POOL_CONNECTION_TIMEOUT_MS,
    3_000,
  ),
  // Opening a connection to Neon costs a TCP, TLS, and login round trip. The
  // open editor polls every few seconds, so keep connections past one idle tab.
  idleTimeoutMillis: parsePositiveInteger(
    process.env.DB_POOL_IDLE_TIMEOUT_MS,
    60_000,
  ),
};

let cachedDb: ReturnType<typeof drizzle> | null = null;
let cachedPool: Pool | null = null;

export const getDb = () => {
  if (cachedDb) return cachedDb;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Missing DATABASE_URL.");
  }

  if (!cachedPool) {
    cachedPool = new Pool({
      connectionString,
      max: poolConfig.max,
      connectionTimeoutMillis: poolConfig.connectionTimeoutMillis,
      idleTimeoutMillis: poolConfig.idleTimeoutMillis,
    });
    // Neon closes idle connections when it suspends. Node treats an "error"
    // event nobody listens to as a crash, and the next visitor would wait for
    // a cold start. The pool has already dropped the connection by now.
    cachedPool.on("error", (error) => logger.warn("db_idle_connection_lost", { error }));
  }

  cachedDb = drizzle({ client: cachedPool });
  return cachedDb;
};
