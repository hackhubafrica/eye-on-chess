import { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/prisma.js";
import { redis } from "../lib/redis.js";
import { authMiddleware } from "../middleware/auth.js";
import {
  adminMiddleware,
  adminRateLimit,
  csrfProtection,
  generateCsrfToken,
  auditLog,
  sanitizeString,
} from "../middleware/admin.js";
import { z } from "zod";
import {
  adminCreateUserBodySchema,
  adminAuditLogQuerySchema,
  adminAuditLogBulkDeleteBodySchema,
  adminEscrowConfigBodySchema,
  adminEscrowActionBodySchema,
  adminEscrowManualBodySchema,
  createBotBodySchema,
  updateBotBodySchema,
} from "../lib/schemas.js";
import { parsePagination } from "../lib/pagination.js";
import {
  SUPPORTED_CURRENCIES,
  InsufficientCurrencyBalanceError,
  consumeHeldCurrencyBalance,
  formatAtomicToDecimal,
  isSupportedCurrency,
  isValidTxHash,
  normalizeAndValidateAddress,
  parseDecimalToAtomic,
  postCurrencyLedger,
  refundHeldCurrencyBalance,
  type SupportedCurrencyCode,
  type SupportedNetwork,
} from "../lib/cryptoCurrency.js";
import {
  apiError,
  VALIDATION_FAILED,
  ADMIN_SELF_DEMOTE,
  ADMIN_SELF_DEACTIVATE,
  ADMIN_LAST_ADMIN,
  ADMIN_SELF_DELETE,
  ADMIN_USER_NOT_FOUND,
  ADMIN_EMAIL_EXISTS,
  ADMIN_USERNAME_EXISTS,
  ADMIN_GAME_NOT_FOUND,
  ADMIN_BOT_NOT_FOUND,
  ADMIN_BOT_ID_EXISTS,
} from "../lib/errorCodes.js";
import { loadBotsFromYaml, type BotDef } from "../../prisma/seed-bots.js";

function parseAuditDateBound(value: string, bound: "start" | "end"): Date | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const parsed =
      bound === "start"
        ? new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0))
        : new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));

    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return null;
    }
    return parsed;
  }

  if (/^\d{4}-\d{2}-\d{2}T.+/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  return null;
}

/** Register admin routes (user management, site settings, CSRF tokens). */
export async function adminRoutes(app: FastifyInstance) {
  // All admin routes require auth + admin role + rate limiting
  app.addHook("preHandler", authMiddleware);
  app.addHook("preHandler", adminMiddleware);
  app.addHook("preHandler", adminRateLimit);
  app.addHook("preHandler", csrfProtection);

  // ── CSRF Token ────────────────────────────────────────
  app.get("/admin/csrf", async (request, reply) => {
    const token = generateCsrfToken();
    reply.setCookie("csrf_token", token, {
      httpOnly: false, // Must be readable by JS
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: 3600_000,
    });
    return { token };
  });

  // ── Dashboard ─────────────────────────────────────────
  app.get("/admin/dashboard", async () => {
    const now = new Date();
    const today = new Date(now.setHours(0, 0, 0, 0));
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [
      totalUsers,
      activeUsers,
      verifiedUsers,
      newUsersWeek,
      totalGames,
      activeGames,
      completedGames,
      abortedGames,
      gamesToday,
      gamesWeek,
      gamesMonth,
      botGames,
      queueDepth,
      resultDist,
      timeControlDist,
      recentAudit,
      topBotGames,
      enabledBots,
      totalBots,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { active: true } }),
      prisma.user.count({ where: { verified: true } }),
      prisma.user.count({ where: { createdAt: { gte: weekAgo } } }),
      prisma.game.count(),
      prisma.game.count({ where: { status: "ACTIVE" } }),
      prisma.game.count({ where: { status: "COMPLETED" } }),
      prisma.game.count({ where: { status: "ABORTED" } }),
      prisma.game.count({ where: { createdAt: { gte: today } } }),
      prisma.game.count({ where: { createdAt: { gte: weekAgo } } }),
      prisma.game.count({ where: { createdAt: { gte: monthAgo } } }),
      prisma.game.count({ where: { isVsBot: true } }),
      redis.llen("analysis:queue"),
      prisma.game.groupBy({
        by: ["result"],
        where: { status: "COMPLETED", result: { not: null } },
        _count: true,
      }),
      prisma.game.groupBy({ by: ["timeControl"], _count: true }),
      prisma.auditLog.findMany({
        take: 5,
        orderBy: { createdAt: "desc" },
        include: { admin: { select: { username: true } } },
      }),
      prisma.game.groupBy({
        by: ["botElo"],
        where: { isVsBot: true, botElo: { not: null } },
        _count: true,
        orderBy: { _count: { botElo: "desc" } },
        take: 5,
      }),
      prisma.botProfile.count({ where: { enabled: true } }),
      prisma.botProfile.count(),
    ]);

    // Map top bot Elos to bot names
    const topBotElos = topBotGames.map((g) => g.botElo as number);
    const botProfiles =
      topBotElos.length > 0
        ? await prisma.botProfile.findMany({
            where: { elo: { in: topBotElos } },
            select: { name: true, avatar: true, elo: true },
          })
        : [];
    const botByElo = new Map(botProfiles.map((b) => [b.elo, b]));
    const topBots = topBotGames.map((g) => {
      const bot = botByElo.get(g.botElo as number);
      return {
        name: bot?.name || `Bot ${g.botElo}`,
        avatar: bot?.avatar || "",
        elo: g.botElo,
        games: g._count,
      };
    });

    // Online users count from Redis
    let onlineCount = 0;
    try {
      const keys = await redis.keys("online:*");
      onlineCount = keys.length;
    } catch {
      // Redis might not have any keys
    }

    const settings = await prisma.siteSettings.findUnique({
      where: { id: "singleton" },
    });

    return {
      stats: {
        totalUsers,
        activeUsers,
        verifiedUsers,
        newUsersWeek,
        totalGames,
        activeGames,
        completedGames,
        abortedGames,
        gamesToday,
        gamesWeek,
        gamesMonth,
        botGames,
        humanGames: totalGames - botGames,
        analysisQueueDepth: queueDepth,
        onlineCount,
        enabledBots,
        totalBots,
      },
      resultDistribution: resultDist.map((r) => ({
        result: r.result,
        count: r._count,
      })),
      timeControlDistribution: timeControlDist.map((t) => ({
        timeControl: t.timeControl,
        count: t._count,
      })),
      topBots,
      recentAudit: recentAudit.map((a) => ({
        action: a.action,
        admin: a.admin.username,
        createdAt: a.createdAt,
      })),
      settings: settings || null,
    };
  });

  // ── Users ─────────────────────────────────────────────
  app.get<{
    Querystring: {
      page?: string;
      limit?: string;
      search?: string;
      sort?: string;
      order?: string;
    };
  }>("/admin/users", async (request) => {
    const { page, limit, skip } = parsePagination(request.query, { maxLimit: 100 });
    const search = request.query.search?.trim();
    const sort = request.query.sort || "createdAt";
    const order = request.query.order === "asc" ? "asc" : "desc";

    const validSorts = ["createdAt", "username", "email", "rating", "role"];
    const orderBy = validSorts.includes(sort) ? { [sort]: order } : { createdAt: "desc" as const };

    const where = search
      ? {
          OR: [
            { username: { contains: search, mode: "insensitive" as const } },
            { email: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : {};

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: {
          id: true,
          email: true,
          username: true,
          rating: true,
          role: true,
          active: true,
          verified: true,
          createdAt: true,
        },
        orderBy,
        skip,
        take: limit,
      }),
      prisma.user.count({ where }),
    ]);

    return {
      users,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  });

  app.patch<{
    Params: { id: string };
    Body: { active?: boolean; verified?: boolean; role?: string };
  }>("/admin/users/:id", async (request, reply) => {
    const { id } = request.params;
    const { active, verified, role } = request.body;
    const adminId = request.user.userId;

    if (id === adminId && role && role !== "ADMIN") {
      return apiError(reply, 400, ADMIN_SELF_DEMOTE, "Cannot demote yourself");
    }

    if (id === adminId && active === false) {
      return apiError(reply, 400, ADMIN_SELF_DEACTIVATE, "Cannot deactivate yourself");
    }

    // Prevent removing last admin
    if (role === "USER") {
      const adminCount = await prisma.user.count({ where: { role: "ADMIN" } });
      const target = await prisma.user.findUnique({ where: { id }, select: { role: true } });
      if (target?.role === "ADMIN" && adminCount <= 1) {
        return apiError(reply, 400, ADMIN_LAST_ADMIN, "Cannot remove the last admin");
      }
    }

    const data: Record<string, unknown> = {};
    if (active !== undefined) data.active = active;
    if (verified !== undefined) data.verified = verified;
    if (role === "USER" || role === "ADMIN") data.role = role;

    const user = await prisma.user.update({
      where: { id },
      data,
      select: {
        id: true,
        email: true,
        username: true,
        role: true,
        active: true,
        verified: true,
      },
    });

    await auditLog(adminId, "user.update", "user", id, data, request.ip);

    return { user };
  });

  app.delete<{ Params: { id: string } }>("/admin/users/:id", async (request, reply) => {
    const { id } = request.params;
    const adminId = request.user.userId;

    if (id === adminId) {
      return apiError(reply, 400, ADMIN_SELF_DELETE, "Cannot delete yourself");
    }

    const target = await prisma.user.findUnique({
      where: { id },
      select: { role: true, username: true },
    });

    if (!target) {
      return apiError(reply, 404, ADMIN_USER_NOT_FOUND, "User not found");
    }

    if (target.role === "ADMIN") {
      const adminCount = await prisma.user.count({ where: { role: "ADMIN" } });
      if (adminCount <= 1) {
        return apiError(reply, 400, ADMIN_LAST_ADMIN, "Cannot delete the last admin");
      }
    }

    await prisma.user.delete({ where: { id } });

    await auditLog(adminId, "user.delete", "user", id, { username: target.username }, request.ip);

    return { success: true };
  });

  // Create user
  app.post<{
    Body: {
      email: string;
      username: string;
      password: string;
      role?: string;
      verified?: boolean;
    };
  }>("/admin/users", { schema: { body: adminCreateUserBodySchema } }, async (request, reply) => {
    const adminId = request.user.userId;
    const { email, username, password, role, verified } = request.body;

    const existingEmail = await prisma.user.findUnique({ where: { email } });
    if (existingEmail) {
      return apiError(reply, 409, ADMIN_EMAIL_EXISTS, "Email already in use");
    }

    const existingUsername = await prisma.user.findUnique({ where: { username } });
    if (existingUsername) {
      return apiError(reply, 409, ADMIN_USERNAME_EXISTS, "Username already taken");
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const user = await prisma.user.create({
      data: {
        email: sanitizeString(email).toLowerCase(),
        username: sanitizeString(username),
        passwordHash,
        role: role === "ADMIN" ? "ADMIN" : "USER",
        verified: verified ?? true,
        tosAccepted: true,
        tosAcceptedAt: new Date(),
      },
    });

    // Create Favorites collection
    await prisma.collection.create({
      data: { userId: user.id, name: "Favorites" },
    });

    await auditLog(
      adminId,
      "user.create",
      "user",
      user.id,
      { email: user.email, username: user.username, role: user.role },
      request.ip
    );

    return {
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
        verified: user.verified,
      },
    };
  });

  // ── Games ─────────────────────────────────────────────
  app.get<{
    Querystring: {
      page?: string;
      limit?: string;
      status?: string;
      search?: string;
    };
  }>("/admin/games", async (request) => {
    const { page, limit, skip } = parsePagination(request.query, { maxLimit: 100 });
    const statusFilter = request.query.status;
    const search = request.query.search?.trim();

    const where: Record<string, unknown> = {};
    if (statusFilter && ["WAITING", "ACTIVE", "COMPLETED", "ABORTED"].includes(statusFilter)) {
      where.status = statusFilter;
    }
    if (search) {
      where.OR = [
        { white: { username: { contains: search, mode: "insensitive" } } },
        { black: { username: { contains: search, mode: "insensitive" } } },
      ];
    }

    const [games, total] = await Promise.all([
      prisma.game.findMany({
        where,
        select: {
          id: true,
          status: true,
          result: true,
          timeControl: true,
          createdAt: true,
          white: { select: { username: true } },
          black: { select: { username: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.game.count({ where }),
    ]);

    return {
      games,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  });

  app.delete<{ Params: { id: string } }>("/admin/games/:id", async (request, reply) => {
    const { id } = request.params;
    const adminId = request.user.userId;

    const game = await prisma.game.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!game) {
      return apiError(reply, 404, ADMIN_GAME_NOT_FOUND, "Game not found");
    }

    await prisma.game.delete({ where: { id } });

    await auditLog(adminId, "game.delete", "game", id, null, request.ip);

    return { success: true };
  });

  // ── Site Settings ─────────────────────────────────────
  app.get("/admin/settings", async () => {
    let settings = await prisma.siteSettings.findUnique({
      where: { id: "singleton" },
    });

    if (!settings) {
      settings = await prisma.siteSettings.create({
        data: {
          siteName: process.env.SITE_NAME || "EyeOnChess",
          registrationOpen: process.env.REGISTRATION_OPEN !== "false",
          maxUsers: parseInt(process.env.MAX_USERS || "0"),
          requireEmailVerification: process.env.REQUIRE_EMAIL_VERIFICATION === "true",
        },
      });
    }

    return { settings };
  });

  app.put<{
    Body: {
      siteName?: string;
      registrationOpen?: boolean;
      maxUsers?: number;
      requireEmailVerification?: boolean;
    };
  }>("/admin/settings", async (request) => {
    const { siteName, registrationOpen, maxUsers, requireEmailVerification } = request.body;
    const adminId = request.user.userId;

    const data: Record<string, unknown> = {};
    if (siteName !== undefined) data.siteName = sanitizeString(siteName).slice(0, 100);
    if (registrationOpen !== undefined) data.registrationOpen = registrationOpen;
    if (maxUsers !== undefined) data.maxUsers = Math.max(0, Math.min(1000000, maxUsers));
    if (requireEmailVerification !== undefined)
      data.requireEmailVerification = requireEmailVerification;

    const settings = await prisma.siteSettings.upsert({
      where: { id: "singleton" },
      update: data,
      create: {
        siteName: (data.siteName as string) || "EyeOnChess",
        registrationOpen: (data.registrationOpen as boolean) ?? true,
        maxUsers: (data.maxUsers as number) ?? 0,
        requireEmailVerification: (data.requireEmailVerification as boolean) ?? false,
      },
    });

    await auditLog(adminId, "settings.update", "settings", "singleton", data, request.ip);

    return { settings };
  });

  // ── Audit Log ─────────────────────────────────────────
  app.get<{
    Querystring: {
      page?: string;
      limit?: string;
      action?: string;
      adminId?: string;
      search?: string;
      from?: string;
      to?: string;
    };
  }>(
    "/admin/audit-log",
    { schema: { querystring: adminAuditLogQuerySchema } },
    async (request, reply) => {
      const { page, limit, skip } = parsePagination(request.query, {
        defaultLimit: 50,
        maxLimit: 100,
      });
      const actionFilter = request.query.action;
      const adminFilter = request.query.adminId;
      const searchFilter = request.query.search?.trim();
      const { from, to } = request.query;

      let fromDate: Date | undefined;
      let toDate: Date | undefined;

      if (from && from.trim() !== "") {
        const parsed = parseAuditDateBound(from, "start");
        if (!parsed) {
          return apiError(reply, 400, VALIDATION_FAILED, "Invalid 'from' date parameter");
        }
        fromDate = parsed;
      }

      if (to && to.trim() !== "") {
        const parsed = parseAuditDateBound(to, "end");
        if (!parsed) {
          return apiError(reply, 400, VALIDATION_FAILED, "Invalid 'to' date parameter");
        }
        toDate = parsed;
      }

      if (fromDate && toDate && fromDate > toDate) {
        return apiError(
          reply,
          400,
          VALIDATION_FAILED,
          "Start date must be before or equal to end date"
        );
      }

      const where: Record<string, unknown> = {};
      if (actionFilter) where.action = { contains: actionFilter };
      if (adminFilter) where.adminId = adminFilter;
      if (searchFilter) {
        where.OR = [
          { targetId: { contains: searchFilter, mode: "insensitive" as const } },
          { details: { contains: searchFilter, mode: "insensitive" as const } },
        ];
      }
      if (fromDate || toDate) {
        where.createdAt = {
          ...(fromDate ? { gte: fromDate } : {}),
          ...(toDate ? { lte: toDate } : {}),
        };
      }

      const [logs, total] = await Promise.all([
        prisma.auditLog.findMany({
          where,
          include: {
            admin: { select: { username: true } },
          },
          orderBy: { createdAt: "desc" },
          skip,
          take: limit,
        }),
        prisma.auditLog.count({ where }),
      ]);

      return {
        logs,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      };
    }
  );

  app.get("/admin/audit-log/metrics", async () => {
    const now = new Date();
    const currentHourStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), 0, 0, 0)
    );
    const windowStart = new Date(currentHourStart.getTime() - 23 * 3600_000);
    const windowStartMs = windowStart.getTime();

    const entries = await prisma.auditLog.findMany({
      where: {
        createdAt: { gte: windowStart },
      },
      select: {
        action: true,
        adminId: true,
        createdAt: true,
      },
    });

    const eventsPerHour = Array.from({ length: 24 }, (_, idx) => {
      const hourDate = new Date(windowStartMs + idx * 3600_000);
      return {
        hour: `${hourDate.toISOString().slice(0, 13)}:00:00Z`,
        label: `${String(hourDate.getUTCHours()).padStart(2, "0")}:00`,
        count: 0,
      };
    });

    const actionCounts = new Map<string, number>();
    const activeAdmins = new Set<string>();

    for (const entry of entries) {
      const createdMs = new Date(entry.createdAt).getTime();
      if (!Number.isNaN(createdMs)) {
        const bucketIdx = Math.min(23, Math.max(0, Math.floor((createdMs - windowStartMs) / 3600_000)));
        eventsPerHour[bucketIdx].count += 1;
      }
      if (entry.action) {
        actionCounts.set(entry.action, (actionCounts.get(entry.action) ?? 0) + 1);
      }
      if (entry.adminId) {
        activeAdmins.add(entry.adminId);
      }
    }

    const topActions = Array.from(actionCounts.entries())
      .map(([action, count]) => ({ action, count }))
      .sort((a, b) => b.count - a.count || a.action.localeCompare(b.action))
      .slice(0, 5);

    let peakHour: { label: string; count: number } | null = null;
    for (const bucket of eventsPerHour) {
      if (bucket.count > 0 && (!peakHour || bucket.count > peakHour.count)) {
        peakHour = { label: bucket.label, count: bucket.count };
      }
    }

    return {
      totalEvents24h: entries.length,
      activeAdmins24h: activeAdmins.size,
      peakHour,
      eventsPerHour,
      topActions,
    };
  });

  app.post<{
    Body: { ids: string[] };
  }>(
    "/admin/audit-log/bulk-delete",
    { schema: { body: adminAuditLogBulkDeleteBodySchema } },
    async (request) => {
      const uniqueIds = Array.from(new Set(request.body.ids));
      const result = await prisma.auditLog.deleteMany({
        where: { id: { in: uniqueIds } },
      });

      return { deletedCount: result.count };
    }
  );

  // ── Bots ────────────────────────────────────────────────

  app.get("/admin/bots", async (request) => {
    const { search, sort, order } = request.query as Record<string, string | undefined>;
    const { page, limit, skip } = parsePagination(
      request.query as { page?: string; limit?: string },
      { maxLimit: 100 }
    );
    const sortField = ["elo", "name", "category", "sortOrder", "createdAt"].includes(sort || "")
      ? sort!
      : "sortOrder";
    const sortOrder = order === "desc" ? "desc" : "asc";

    const where = search
      ? {
          OR: [
            { name: { contains: search, mode: "insensitive" as const } },
            { botId: { contains: search, mode: "insensitive" as const } },
            { category: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : {};

    const [bots, total] = await Promise.all([
      prisma.botProfile.findMany({
        where,
        orderBy: { [sortField]: sortOrder },
        skip,
        take: limit,
      }),
      prisma.botProfile.count({ where }),
    ]);

    return {
      bots: bots.map((b) => ({
        id: b.id,
        botId: b.botId,
        name: b.name,
        elo: b.elo,
        description: b.description,
        avatar: b.avatar,
        tier: b.tier,
        category: b.category,
        enabled: b.enabled,
        sortOrder: b.sortOrder,
        randomMoveChance: b.randomMoveChance,
        blunderChance: b.blunderChance,
        captureGreed: b.captureGreed,
        aggressionBias: b.aggressionBias,
        maxDepth: b.maxDepth,
        queenEarly: b.queenEarly,
        pawnPusher: b.pawnPusher,
        messages: b.messages ?? null,
        preferredOpenings: b.preferredOpenings ?? null,
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  });

  app.post("/admin/bots", { schema: { body: createBotBodySchema } }, async (request, reply) => {
    const body = request.body as z.infer<typeof createBotBodySchema>;

    const existing = await prisma.botProfile.findUnique({ where: { botId: body.botId } });
    if (existing) return apiError(reply, 409, ADMIN_BOT_ID_EXISTS, "Bot ID already exists");

    const maxSort = await prisma.botProfile.aggregate({ _max: { sortOrder: true } });
    const bot = await prisma.botProfile.create({
      data: {
        botId: body.botId,
        name: sanitizeString(body.name),
        elo: body.elo,
        description: sanitizeString(body.description),
        avatar: body.avatar,
        tier: body.tier,
        category: body.category,
        enabled: body.enabled ?? true,
        randomMoveChance: body.randomMoveChance ?? 0,
        blunderChance: body.blunderChance ?? 0,
        captureGreed: body.captureGreed ?? 0,
        aggressionBias: body.aggressionBias ?? 0,
        maxDepth: body.maxDepth ?? 3,
        queenEarly: body.queenEarly ?? false,
        pawnPusher: body.pawnPusher ?? false,
        sortOrder: (maxSort._max.sortOrder ?? 0) + 1,
        messages: body.messages,
        preferredOpenings: body.preferredOpenings,
      },
    });

    await auditLog(
      request.user.userId,
      "bot.create",
      "BotProfile",
      bot.id,
      { botId: body.botId, name: bot.name, elo: bot.elo },
      request.ip
    );

    return { bot };
  });

  app.patch<{ Params: { id: string } }>(
    "/admin/bots/:id",
    { schema: { body: updateBotBodySchema } },
    async (request, reply) => {
      const { id } = request.params;
      const body = request.body as z.infer<typeof updateBotBodySchema>;

      const existing = await prisma.botProfile.findUnique({ where: { id } });
      if (!existing) return apiError(reply, 404, ADMIN_BOT_NOT_FOUND, "Bot not found");

      const data: Record<string, unknown> = {};
      const entries = Object.entries(body) as [string, unknown][];
      for (const [key, value] of entries) {
        if (value !== undefined) {
          data[key] = typeof value === "string" ? sanitizeString(value) : value;
        }
      }

      const bot = await prisma.botProfile.update({ where: { id }, data });

      await auditLog(request.user.userId, "bot.update", "BotProfile", id, data, request.ip);

      return { bot };
    }
  );

  app.delete<{ Params: { id: string } }>("/admin/bots/:id", async (request, reply) => {
    const { id } = request.params;

    const existing = await prisma.botProfile.findUnique({ where: { id } });
    if (!existing) return apiError(reply, 404, ADMIN_BOT_NOT_FOUND, "Bot not found");

    await prisma.botProfile.delete({ where: { id } });

    await auditLog(
      request.user.userId,
      "bot.delete",
      "BotProfile",
      id,
      { botId: existing.botId, name: existing.name },
      request.ip
    );

    return { success: true };
  });

  app.post("/admin/bots/reseed", async (request) => {
    let bots: BotDef[];
    try {
      bots = loadBotsFromYaml();
    } catch {
      return { error: "Could not load bots.yml" };
    }

    let created = 0;
    let updated = 0;

    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      const existing = await prisma.botProfile.findUnique({ where: { botId: bot.id } });

      const data = {
        name: bot.name,
        elo: bot.elo,
        description: bot.description,
        avatar: bot.avatar,
        category: bot.category,
        tier: bot.tier,
        randomMoveChance: bot.randomMoveChance,
        blunderChance: bot.blunderChance,
        captureGreed: bot.captureGreed,
        aggressionBias: bot.aggressionBias,
        maxDepth: bot.maxDepth,
        queenEarly: bot.queenEarly,
        pawnPusher: bot.pawnPusher,
        sortOrder: i,
        messages: bot.messages ?? undefined,
        preferredOpenings: bot.preferredOpenings ?? undefined,
      };

      if (existing) {
        await prisma.botProfile.update({ where: { botId: bot.id }, data });
        updated++;
      } else {
        await prisma.botProfile.create({ data: { botId: bot.id, ...data } });
        created++;
      }
    }

    await auditLog(
      request.user.userId,
      "bot.reseed",
      "BotProfile",
      "all",
      { created, updated, total: bots.length },
      request.ip
    );

    return { created, updated };
  });

  // ── Escrow Treasury & Fund Management ─────────────────

  app.get<{
    Querystring: {
      page?: string;
      limit?: string;
      status?: string;
      direction?: string;
      currency?: string;
    };
  }>("/admin/escrow", async (request) => {
    const { page, limit, skip } = parsePagination(request.query, { maxLimit: 100 });
    const where: Record<string, unknown> = {};
    if (
      request.query.status &&
      ["PENDING_RECEIPT", "RECEIVED", "PENDING_DISBURSEMENT", "DISBURSED", "REJECTED"].includes(
        request.query.status
      )
    ) {
      where.status = request.query.status;
    }
    if (
      request.query.direction &&
      ["DEPOSIT_TO_ESCROW", "DISBURSEMENT_FROM_ESCROW"].includes(request.query.direction)
    ) {
      where.direction = request.query.direction;
    }
    if (request.query.currency && isSupportedCurrency(request.query.currency)) {
      where.currency = request.query.currency;
    }

    const [config, allBalances, allTransfers, transfers, total, gameEscrows] = await Promise.all([
      prisma.escrowTreasuryConfig.findUnique({ where: { id: "singleton" } }),
      prisma.currencyBalance.findMany(),
      prisma.escrowTransfer.findMany({
        select: { currency: true, direction: true, status: true, amountAtomic: true },
      }),
      prisma.escrowTransfer.findMany({
        where,
        include: {
          user: { select: { id: true, username: true, email: true } },
          externalWallet: { select: { id: true, label: true, network: true, address: true, verified: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.escrowTransfer.count({ where }),
      prisma.gameEscrow.findMany({
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
    ]);

    const summaryByCurrency = (Object.keys(SUPPORTED_CURRENCIES) as SupportedCurrencyCode[]).map(
      (code) => {
        const meta = SUPPORTED_CURRENCIES[code];
        const currencyBalances = allBalances.filter((b) => b.currency === code);
        const availableAtomic = currencyBalances.reduce((acc, b) => acc + b.balanceAtomic, 0n);
        const heldAtomic = currencyBalances.reduce((acc, b) => acc + b.heldAtomic, 0n);

        const matchingTransfers = allTransfers.filter((t) => t.currency === code);
        const pendingReceipts = matchingTransfers.filter((t) => t.status === "PENDING_RECEIPT");
        const pendingDisbursements = matchingTransfers.filter(
          (t) => t.status === "PENDING_DISBURSEMENT"
        );
        const received = matchingTransfers.filter((t) => t.status === "RECEIVED");
        const disbursed = matchingTransfers.filter((t) => t.status === "DISBURSED");

        const pendingReceiptAtomic = pendingReceipts.reduce((acc, t) => acc + t.amountAtomic, 0n);
        const pendingDisbursementAtomic = pendingDisbursements.reduce(
          (acc, t) => acc + t.amountAtomic,
          0n
        );
        const totalReceivedAtomic = received.reduce((acc, t) => acc + t.amountAtomic, 0n);
        const totalDisbursedAtomic = disbursed.reduce((acc, t) => acc + t.amountAtomic, 0n);

        return {
          currency: code,
          name: meta.name,
          decimals: meta.decimals,
          availableAtomic: availableAtomic.toString(),
          availableFormatted: formatAtomicToDecimal(availableAtomic, meta.decimals),
          heldAtomic: heldAtomic.toString(),
          heldFormatted: formatAtomicToDecimal(heldAtomic, meta.decimals),
          pendingReceiptCount: pendingReceipts.length,
          pendingReceiptAtomic: pendingReceiptAtomic.toString(),
          pendingReceiptFormatted: formatAtomicToDecimal(pendingReceiptAtomic, meta.decimals),
          pendingDisbursementCount: pendingDisbursements.length,
          pendingDisbursementAtomic: pendingDisbursementAtomic.toString(),
          pendingDisbursementFormatted: formatAtomicToDecimal(
            pendingDisbursementAtomic,
            meta.decimals
          ),
          totalReceivedFormatted: formatAtomicToDecimal(totalReceivedAtomic, meta.decimals),
          totalDisbursedFormatted: formatAtomicToDecimal(totalDisbursedAtomic, meta.decimals),
          usdEstimate:
            ((Number(availableAtomic) + Number(heldAtomic)) / 10 ** meta.decimals) *
            meta.usdReferenceRate,
        };
      }
    );

    const totalUsdEscrow = summaryByCurrency.reduce((acc, item) => acc + item.usdEstimate, 0);

    return {
      config: {
        evmAddress: config?.evmAddress ?? "",
        solanaAddress: config?.solanaAddress ?? "",
        bitcoinAddress: config?.bitcoinAddress ?? "",
        exchangeFeeBps: config?.exchangeFeeBps ?? 10,
        updatedAt: config?.updatedAt ?? null,
      },
      overview: {
        totalUsdHeld: Number(totalUsdEscrow.toFixed(2)),
        pendingReceipts: allTransfers.filter((t) => t.status === "PENDING_RECEIPT").length,
        pendingDisbursements: allTransfers.filter((t) => t.status === "PENDING_DISBURSEMENT")
          .length,
        totalTransfers: allTransfers.length,
      },
      currencySummary: summaryByCurrency,
      transfers: transfers.map((t) => {
        const decimals = isSupportedCurrency(t.currency)
          ? SUPPORTED_CURRENCIES[t.currency].decimals
          : 8;
        return {
          ...t,
          amountAtomic: t.amountAtomic.toString(),
          amountFormatted: formatAtomicToDecimal(t.amountAtomic, decimals),
        };
      }),
      gameEscrows,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  });

  app.patch(
    "/admin/escrow/config",
    { schema: { body: adminEscrowConfigBodySchema } },
    async (request, reply) => {
      const adminId = request.user.userId;
      const body = request.body as z.infer<typeof adminEscrowConfigBodySchema>;

      let evmAddress: string | undefined;
      if (body.evmAddress !== undefined) {
        const trimmed = body.evmAddress.trim();
        if (trimmed === "") {
          evmAddress = "";
        } else {
          const normalized = normalizeAndValidateAddress("EVM", trimmed);
          if (!normalized) {
            return apiError(reply, 400, VALIDATION_FAILED, "Invalid EVM escrow address");
          }
          evmAddress = normalized;
        }
      }

      let solanaAddress: string | undefined;
      if (body.solanaAddress !== undefined) {
        const trimmed = body.solanaAddress.trim();
        if (trimmed === "") {
          solanaAddress = "";
        } else {
          const normalized = normalizeAndValidateAddress("SOLANA", trimmed);
          if (!normalized) {
            return apiError(reply, 400, VALIDATION_FAILED, "Invalid Solana escrow address");
          }
          solanaAddress = normalized;
        }
      }

      let bitcoinAddress: string | undefined;
      if (body.bitcoinAddress !== undefined) {
        const trimmed = body.bitcoinAddress.trim();
        if (trimmed === "") {
          bitcoinAddress = "";
        } else {
          const normalized = normalizeAndValidateAddress("BITCOIN", trimmed);
          if (!normalized) {
            return apiError(reply, 400, VALIDATION_FAILED, "Invalid Bitcoin escrow address");
          }
          bitcoinAddress = normalized;
        }
      }

      const updateData = {
        ...(evmAddress !== undefined ? { evmAddress } : {}),
        ...(solanaAddress !== undefined ? { solanaAddress } : {}),
        ...(bitcoinAddress !== undefined ? { bitcoinAddress } : {}),
        ...(body.exchangeFeeBps !== undefined ? { exchangeFeeBps: body.exchangeFeeBps } : {}),
        updatedByAdminId: adminId,
      };

      const config = await prisma.escrowTreasuryConfig.upsert({
        where: { id: "singleton" },
        create: {
          id: "singleton",
          evmAddress: evmAddress ?? "",
          solanaAddress: solanaAddress ?? "",
          bitcoinAddress: bitcoinAddress ?? "",
          exchangeFeeBps: body.exchangeFeeBps ?? 10,
          updatedByAdminId: adminId,
        },
        update: updateData,
      });

      await auditLog(
        adminId,
        "escrow.config_update",
        "EscrowTreasuryConfig",
        "singleton",
        updateData,
        request.ip
      );

      return { config };
    }
  );

  app.post<{ Params: { id: string } }>(
    "/admin/escrow/transfers/:id/receive",
    { schema: { body: adminEscrowActionBodySchema } },
    async (request, reply) => {
      const adminId = request.user.userId;
      const { id } = request.params;
      const body = (request.body ?? {}) as z.infer<typeof adminEscrowActionBodySchema>;

      const outcome = await prisma.$transaction(async (tx) => {
        const transfer = await tx.escrowTransfer.findUnique({ where: { id } });
        if (!transfer || transfer.direction !== "DEPOSIT_TO_ESCROW") {
          return { status: "not-found" as const };
        }
        if (transfer.status !== "PENDING_RECEIPT") {
          return { status: "invalid-state" as const };
        }

        const txHash = body.txHash?.trim() || transfer.txHash;
        if (txHash && !isValidTxHash(transfer.network as SupportedNetwork, txHash)) {
          return { status: "invalid-tx" as const };
        }

        const updated = await tx.escrowTransfer.updateMany({
          where: { id, status: "PENDING_RECEIPT" },
          data: {
            status: "RECEIVED",
            txHash: txHash ?? null,
            adminNote: body.adminNote ? sanitizeString(body.adminNote) : transfer.adminNote,
            processedByAdminId: adminId,
            processedAt: new Date(),
          },
        });
        if (updated.count !== 1) return { status: "invalid-state" as const };

        const currency = transfer.currency as SupportedCurrencyCode;
        await postCurrencyLedger(tx, {
          userId: transfer.userId,
          accountScope: "USER_BALANCE",
          currency,
          amountAtomic: transfer.amountAtomic,
          type: "ESCROW_DEPOSIT",
          idempotencyKey: `escrow-receive:${transfer.id}:user`,
          referenceId: transfer.id,
        });
        await postCurrencyLedger(tx, {
          userId: null,
          accountScope: "ESCROW_VAULT",
          currency,
          amountAtomic: transfer.amountAtomic,
          type: "ESCROW_DEPOSIT",
          idempotencyKey: `escrow-receive:${transfer.id}:vault`,
          referenceId: transfer.id,
        });

        const refreshed = await tx.escrowTransfer.findUnique({ where: { id } });
        return { status: "received" as const, transfer: refreshed ?? transfer };
      });

      if (outcome.status === "not-found") {
        return apiError(reply, 404, "ESCROW_TRANSFER_NOT_FOUND", "Escrow deposit not found");
      }
      if (outcome.status === "invalid-tx") {
        return apiError(reply, 400, VALIDATION_FAILED, "Invalid transaction hash format");
      }
      if (outcome.status === "invalid-state") {
        return apiError(
          reply,
          400,
          "ESCROW_INVALID_STATE",
          "Transfer is no longer pending receipt"
        );
      }

      await auditLog(
        adminId,
        "escrow.receive",
        "EscrowTransfer",
        id,
        {
          currency: outcome.transfer.currency,
          amountAtomic: outcome.transfer.amountAtomic.toString(),
          txHash: outcome.transfer.txHash,
        },
        request.ip
      );

      const decimals = isSupportedCurrency(outcome.transfer.currency)
        ? SUPPORTED_CURRENCIES[outcome.transfer.currency].decimals
        : 8;

      return {
        transfer: {
          ...outcome.transfer,
          amountAtomic: outcome.transfer.amountAtomic.toString(),
          amountFormatted: formatAtomicToDecimal(outcome.transfer.amountAtomic, decimals),
        },
      };
    }
  );

  app.post<{ Params: { id: string } }>(
    "/admin/escrow/transfers/:id/disburse",
    { schema: { body: adminEscrowActionBodySchema } },
    async (request, reply) => {
      const adminId = request.user.userId;
      const { id } = request.params;
      const body = (request.body ?? {}) as z.infer<typeof adminEscrowActionBodySchema>;

      const outcome = await prisma.$transaction(async (tx) => {
        const transfer = await tx.escrowTransfer.findUnique({ where: { id } });
        if (!transfer || transfer.direction !== "DISBURSEMENT_FROM_ESCROW") {
          return { status: "not-found" as const };
        }
        if (transfer.status !== "PENDING_DISBURSEMENT") {
          return { status: "invalid-state" as const };
        }

        const txHash = body.txHash?.trim();
        if (!txHash || !isValidTxHash(transfer.network as SupportedNetwork, txHash)) {
          return { status: "invalid-tx" as const };
        }

        const updated = await tx.escrowTransfer.updateMany({
          where: { id, status: "PENDING_DISBURSEMENT" },
          data: {
            status: "DISBURSED",
            txHash,
            adminNote: body.adminNote ? sanitizeString(body.adminNote) : transfer.adminNote,
            processedByAdminId: adminId,
            processedAt: new Date(),
          },
        });
        if (updated.count !== 1) return { status: "invalid-state" as const };

        const currency = transfer.currency as SupportedCurrencyCode;
        await consumeHeldCurrencyBalance(tx, {
          userId: transfer.userId,
          currency,
          amountAtomic: transfer.amountAtomic,
          type: "ESCROW_WITHDRAW_DISBURSE",
          idempotencyKey: `escrow-disburse:${transfer.id}`,
          referenceId: transfer.id,
        });

        const refreshed = await tx.escrowTransfer.findUnique({ where: { id } });
        return { status: "disbursed" as const, transfer: refreshed ?? transfer };
      });

      if (outcome.status === "not-found") {
        return apiError(reply, 404, "ESCROW_TRANSFER_NOT_FOUND", "Escrow disbursement not found");
      }
      if (outcome.status === "invalid-tx") {
        return apiError(
          reply,
          400,
          VALIDATION_FAILED,
          "A valid payout transaction hash is required for disbursement"
        );
      }
      if (outcome.status === "invalid-state") {
        return apiError(
          reply,
          400,
          "ESCROW_INVALID_STATE",
          "Transfer is no longer pending disbursement"
        );
      }

      await auditLog(
        adminId,
        "escrow.disburse",
        "EscrowTransfer",
        id,
        {
          currency: outcome.transfer.currency,
          amountAtomic: outcome.transfer.amountAtomic.toString(),
          toAddress: outcome.transfer.toAddress,
          txHash: outcome.transfer.txHash,
        },
        request.ip
      );

      const decimals = isSupportedCurrency(outcome.transfer.currency)
        ? SUPPORTED_CURRENCIES[outcome.transfer.currency].decimals
        : 8;

      return {
        transfer: {
          ...outcome.transfer,
          amountAtomic: outcome.transfer.amountAtomic.toString(),
          amountFormatted: formatAtomicToDecimal(outcome.transfer.amountAtomic, decimals),
        },
      };
    }
  );

  app.post<{ Params: { id: string } }>(
    "/admin/escrow/transfers/:id/reject",
    { schema: { body: adminEscrowActionBodySchema } },
    async (request, reply) => {
      const adminId = request.user.userId;
      const { id } = request.params;
      const body = (request.body ?? {}) as z.infer<typeof adminEscrowActionBodySchema>;

      const outcome = await prisma.$transaction(async (tx) => {
        const transfer = await tx.escrowTransfer.findUnique({ where: { id } });
        if (!transfer) return { status: "not-found" as const };
        if (
          transfer.status !== "PENDING_RECEIPT" &&
          transfer.status !== "PENDING_DISBURSEMENT"
        ) {
          return { status: "invalid-state" as const };
        }

        const updated = await tx.escrowTransfer.updateMany({
          where: { id, status: transfer.status },
          data: {
            status: "REJECTED",
            adminNote: body.adminNote ? sanitizeString(body.adminNote) : transfer.adminNote,
            processedByAdminId: adminId,
            processedAt: new Date(),
          },
        });
        if (updated.count !== 1) return { status: "invalid-state" as const };

        if (transfer.direction === "DISBURSEMENT_FROM_ESCROW") {
          await refundHeldCurrencyBalance(tx, {
            userId: transfer.userId,
            currency: transfer.currency as SupportedCurrencyCode,
            amountAtomic: transfer.amountAtomic,
            type: "ESCROW_WITHDRAW_REFUND",
            idempotencyKey: `escrow-reject-refund:${transfer.id}`,
            referenceId: transfer.id,
          });
        }

        const refreshed = await tx.escrowTransfer.findUnique({ where: { id } });
        return { status: "rejected" as const, transfer: refreshed ?? transfer };
      });

      if (outcome.status === "not-found") {
        return apiError(reply, 404, "ESCROW_TRANSFER_NOT_FOUND", "Escrow transfer not found");
      }
      if (outcome.status === "invalid-state") {
        return apiError(reply, 400, "ESCROW_INVALID_STATE", "Only pending transfers can be rejected");
      }

      await auditLog(
        adminId,
        "escrow.reject",
        "EscrowTransfer",
        id,
        {
          direction: outcome.transfer.direction,
          currency: outcome.transfer.currency,
          amountAtomic: outcome.transfer.amountAtomic.toString(),
          adminNote: outcome.transfer.adminNote,
        },
        request.ip
      );

      const decimals = isSupportedCurrency(outcome.transfer.currency)
        ? SUPPORTED_CURRENCIES[outcome.transfer.currency].decimals
        : 8;

      return {
        transfer: {
          ...outcome.transfer,
          amountAtomic: outcome.transfer.amountAtomic.toString(),
          amountFormatted: formatAtomicToDecimal(outcome.transfer.amountAtomic, decimals),
        },
      };
    }
  );

  app.post(
    "/admin/escrow/disburse-manual",
    { schema: { body: adminEscrowManualBodySchema } },
    async (request, reply) => {
      const adminId = request.user.userId;
      const body = request.body as z.infer<typeof adminEscrowManualBodySchema>;
      const meta = SUPPORTED_CURRENCIES[body.currency];
      const amountAtomic = parseDecimalToAtomic(body.amount, meta.decimals);
      if (!amountAtomic) {
        return apiError(reply, 400, VALIDATION_FAILED, `Invalid ${body.currency} amount`);
      }

      const targetUser = await prisma.user.findUnique({
        where: { id: body.userId },
        select: { id: true, username: true },
      });
      if (!targetUser) {
        return apiError(reply, 404, ADMIN_USER_NOT_FOUND, "User not found");
      }

      const opId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      try {
        await prisma.$transaction(async (tx) => {
          const signedAmount = body.action === "CREDIT_FROM_ESCROW" ? amountAtomic : -amountAtomic;
          await postCurrencyLedger(tx, {
            userId: targetUser.id,
            accountScope: "USER_BALANCE",
            currency: body.currency,
            amountAtomic: signedAmount,
            type: "ADMIN_ADJUSTMENT",
            idempotencyKey: `admin-manual:${opId}:user`,
            referenceId: body.txHash?.trim() || undefined,
          });
          await postCurrencyLedger(tx, {
            userId: null,
            accountScope: "ESCROW_VAULT",
            currency: body.currency,
            amountAtomic: signedAmount,
            type: "ADMIN_ADJUSTMENT",
            idempotencyKey: `admin-manual:${opId}:vault`,
            referenceId: body.txHash?.trim() || undefined,
          });
        });
      } catch (err) {
        if (err instanceof InsufficientCurrencyBalanceError) {
          return apiError(reply, 400, "INSUFFICIENT_BALANCE", err.message);
        }
        throw err;
      }

      await auditLog(
        adminId,
        "escrow.manual_adjustment",
        "User",
        targetUser.id,
        {
          username: targetUser.username,
          action: body.action,
          currency: body.currency,
          amount: body.amount,
          txHash: body.txHash?.trim() || null,
          adminNote: body.adminNote ? sanitizeString(body.adminNote) : null,
        },
        request.ip
      );

      return {
        success: true,
        userId: targetUser.id,
        currency: body.currency,
        amountFormatted: formatAtomicToDecimal(amountAtomic, meta.decimals),
      };
    }
  );
}
