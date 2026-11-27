import { PrismaClient } from "@prisma/client";
import { getRequestId } from "./requestContext.js";
import { logger } from "./logger.js";

const SLOW_QUERY_THRESHOLD_MS = 100;

/** Shared Prisma client instance for database access. */
let prisma: PrismaClient;
try {
  prisma = new PrismaClient({
    log: [{ emit: "event", level: "query" }],
  });

  /**
   * Log slow queries (> 100ms) with request ID for tracing.
   */
  prisma.$on("query" as never, (e: { duration: number; query: string; params: string }) => {
    if (e.duration > SLOW_QUERY_THRESHOLD_MS) {
      const reqId = getRequestId();
      logger.warn(
        { duration: e.duration, query: e.query.slice(0, 200), ...(reqId ? { reqId } : {}) },
        "slow query"
      );
    }
  });
} catch {
  console.warn("[AI Studio] Database not connected — using mock");
  const noOp = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    create: async (d?: { data?: Record<string, unknown> }) => d?.data ?? {},
    update: async (d?: { data?: Record<string, unknown> }) => d?.data ?? {},
    updateMany: async () => ({ count: 0 }),
    delete: async () => ({}),
    deleteMany: async () => ({ count: 0 }),
    count: async () => 0,
  };
  prisma = new Proxy(
    {},
    {
      get: (_, prop) => {
        if (prop === "$on" || prop === "$disconnect" || prop === "$connect") return () => {};
        if (prop === "$queryRaw") return async () => [];
        if (prop === "$transaction")
          return async (fn: (tx: PrismaClient) => Promise<unknown>) =>
            typeof fn === "function" ? fn(prisma) : [];
        return noOp;
      },
    }
  ) as unknown as PrismaClient;
}

export { prisma };
