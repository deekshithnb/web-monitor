import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, inject } from "vitest";
import type { Store } from "@/lib/db";

// Gives a test file its own empty database. Call at the top of the file,
// before anything connects; lib/db.ts reads MONGODB_URI / MONGODB_DB on the
// first getStore() call, and each test file runs in its own worker.
export function useTestDb(name: string) {
  process.env.MONGODB_URI = inject("mongoUri");
  process.env.MONGODB_DB = `test_${name}_${randomBytes(3).toString("hex")}`;
  let store: Store;
  beforeAll(async () => {
    const { getStore } = await import("@/lib/db");
    store = await getStore();
  });
  afterAll(async () => {
    await store?.db.dropDatabase();
    const { closeStore } = await import("@/lib/db");
    await closeStore();
  });
  return {
    get store() {
      return store;
    },
    /** Empties every collection (indexes stay), for tests that need a clean slate. */
    async clear() {
      const cols = await store.db.collections();
      await Promise.all(cols.map((c) => c.deleteMany({})));
    },
  };
}

/** Milliseconds ago as a Date. */
export const ago = (ms: number) => new Date(Date.now() - ms);
export const MIN = 60_000;
export const HOUR = 3_600_000;
