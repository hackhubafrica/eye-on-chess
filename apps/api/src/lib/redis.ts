// MOCKED — in-memory, data lost on container sleep
const store = new Map<string, unknown>();
const sets = new Map<string, Set<string>>();
const lists = new Map<string, string[]>();

interface MockPipeline {
  incr: (k: string) => MockPipeline;
  expire: (k: string, _ttl: number) => MockPipeline;
  exists: (k: string) => MockPipeline;
  set: (k: string, v: string) => MockPipeline;
  del: (k: string) => MockPipeline;
  sadd: (k: string, v: string) => MockPipeline;
  srem: (k: string, v: string) => MockPipeline;
  exec: () => Promise<[null, unknown][]>;
}

export const redis = {
  get: async (k: string): Promise<string | null> => {
    const val = store.get(k);
    return val !== undefined ? String(val) : null;
  },
  set: async (k: string, v: string, ...args: unknown[]): Promise<"OK" | null> => {
    if (args.includes("NX") && store.has(k)) return null;
    store.set(k, v);
    return "OK";
  },
  setex: async (k: string, _ttl: number, v: string): Promise<"OK"> => {
    store.set(k, v);
    return "OK";
  },
  del: async (...keys: string[]): Promise<number> => {
    let count = 0;
    for (const k of keys) {
      if (store.delete(k)) count++;
      lists.delete(k);
      sets.delete(k);
    }
    return count;
  },
  incr: async (k: string): Promise<number> => {
    const n = Number(store.get(k) || 0) + 1;
    store.set(k, String(n));
    return n;
  },
  expire: async (_k: string, _ttl: number): Promise<number> => 1,
  exists: async (k: string): Promise<number> => (store.has(k) ? 1 : 0),
  keys: async (pattern: string): Promise<string[]> => {
    const prefix = pattern.replace(/\*$/, "");
    return Array.from(store.keys()).filter((k) => k.startsWith(prefix));
  },
  llen: async (k: string): Promise<number> => lists.get(k)?.length ?? 0,
  lpop: async (k: string): Promise<string | null> => lists.get(k)?.shift() ?? null,
  lpush: async (k: string, ...vals: string[]): Promise<number> => {
    const list = lists.get(k) ?? [];
    list.unshift(...vals);
    lists.set(k, list);
    return list.length;
  },
  rpush: async (k: string, ...vals: string[]): Promise<number> => {
    const list = lists.get(k) ?? [];
    list.push(...vals);
    lists.set(k, list);
    return list.length;
  },
  smembers: async (k: string): Promise<string[]> => Array.from(sets.get(k) ?? []),
  sadd: async (k: string, ...vals: string[]): Promise<number> => {
    const s = sets.get(k) ?? new Set<string>();
    let added = 0;
    for (const v of vals) {
      if (!s.has(v)) {
        s.add(v);
        added++;
      }
    }
    sets.set(k, s);
    return added;
  },
  srem: async (k: string, ...vals: string[]): Promise<number> => {
    const s = sets.get(k);
    if (!s) return 0;
    let removed = 0;
    for (const v of vals) {
      if (s.delete(v)) removed++;
    }
    return removed;
  },
  ping: async (): Promise<string> => "PONG",
  quit: async (): Promise<"OK"> => "OK",
  pipeline: (): MockPipeline => {
    const ops: (() => unknown)[] = [];
    const p: MockPipeline = {
      incr: (k) => {
        ops.push(() => {
          const n = Number(store.get(k) || 0) + 1;
          store.set(k, String(n));
          return n;
        });
        return p;
      },
      expire: () => {
        ops.push(() => 1);
        return p;
      },
      exists: (k) => {
        ops.push(() => (store.has(k) ? 1 : 0));
        return p;
      },
      set: (k, v) => {
        ops.push(() => {
          store.set(k, v);
          return "OK";
        });
        return p;
      },
      del: (k) => {
        ops.push(() => (store.delete(k) ? 1 : 0));
        return p;
      },
      sadd: (k, v) => {
        ops.push(() => {
          const s = sets.get(k) ?? new Set<string>();
          const had = s.has(v);
          s.add(v);
          sets.set(k, s);
          return had ? 0 : 1;
        });
        return p;
      },
      srem: (k, v) => {
        ops.push(() => (sets.get(k)?.delete(v) ? 1 : 0));
        return p;
      },
      exec: async () => ops.map((fn) => [null, fn()]),
    };
    return p;
  },
};

function onlineKey(userId: string) {
  return `online:${userId}`;
}

/**
 * Mark a user as online with a TTL-based expiry.
 * @param userId - The user to mark online.
 */
export async function setOnline(userId: string) {
  await redis.setex(onlineKey(userId), 30, "1");
}

/**
 * Remove a user's online status immediately.
 * @param userId - The user to mark offline.
 */
export async function setOffline(userId: string) {
  await redis.del(onlineKey(userId));
}

/**
 * Check whether a user is currently online.
 * @param userId - The user to check.
 * @returns True if the user is online.
 */
export async function isOnline(userId: string): Promise<boolean> {
  return (await redis.exists(onlineKey(userId))) === 1;
}

/**
 * Enforce a rate limit of 5 reactions per 10 seconds per user per game.
 * @param gameId - The game identifier.
 * @param userId - The user sending the reaction.
 * @returns True if the reaction is within the rate limit.
 */
export async function checkReactionRateLimit(gameId: string, userId: string): Promise<boolean> {
  const key = `reaction:limit:${gameId}:${userId}`;
  const pipeline = redis.pipeline();
  pipeline.incr(key);
  pipeline.expire(key, 10);
  const results = await pipeline.exec();
  const count = (results?.[0]?.[1] as number) || 0;
  return count <= 5;
}

/**
 * Check online status for multiple users in a single pipeline call.
 * @param userIds - Array of user IDs to check.
 * @returns A map of user ID to online status.
 */
export async function bulkIsOnline(userIds: string[]): Promise<Record<string, boolean>> {
  if (userIds.length === 0) return {};

  const pipeline = redis.pipeline();
  for (const id of userIds) {
    pipeline.exists(onlineKey(id));
  }
  const results = await pipeline.exec();

  const map: Record<string, boolean> = {};
  userIds.forEach((id, i) => {
    map[id] = results?.[i]?.[1] === 1;
  });
  return map;
}
