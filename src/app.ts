import crypto from "node:crypto";
import express from "express";
import helmet from "helmet";
import { z } from "zod";
import type { Config } from "./config/index.js";
import type { AppStore } from "./db/store.js";
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "./errors/index.js";
import { StoreTokenIssuer } from "./rewards/store-token-issuer.js";
import {
  generatePartnerApiKey,
  hashApiKey,
  hashPassword,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
  type JwtUserPayload,
} from "./security/auth.js";
import {
  getDefaultScopes,
  hasScope,
  validateScopes,
  type PartnerScope,
} from "./security/partner-scopes.js";

interface AuthedRequest extends express.Request {
  user?: JwtUserPayload;
  partner?: { id: string; name: string; scopes: string[] };
}

const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(120).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const createTrackSchema = z.object({
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200),
  duration: z.number().int().min(1).max(86400),
  fileUrl: z.string().url().optional(),
});

const completeListenSchema = z.object({
  listenEventId: z.string().min(1),
  duration: z.number().int().min(1).max(86400),
});

const createPostSchema = z.object({
  caption: z.string().trim().max(1000).optional(),
  imageUrl: z.string().url().max(2048),
  imageHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/i, "imageHash must be a 64-char hex SHA-256")
    .optional(),
});

const createPartnerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  kind: z.enum(["ai", "api"]),
  description: z.string().trim().max(500).optional(),
  ownerContact: z.string().trim().max(255).optional(),
  status: z.enum(["pending", "active", "suspended"]).optional(),
});

const updatePartnerStatusSchema = z.object({
  status: z.enum(["pending", "active", "suspended"]),
});

const createPartnerKeySchema = z.object({
  scopes: z.array(z.string().min(1)).min(1).optional(),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ValidationError("Invalid request body", {
      issues: parsed.error.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      })),
    });
  }
  return parsed.data;
}

function parseLimit(raw: unknown, fallback = 50, max = 100): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(Math.floor(num), max);
}

function asyncHandler(
  fn: (req: AuthedRequest, res: express.Response, next: express.NextFunction) => Promise<void>,
): express.RequestHandler {
  return (req, res, next) => {
    void fn(req as AuthedRequest, res, next).catch(next);
  };
}

export function createApp(deps: { config: Config; store: AppStore }): express.Express {
  const { config, store } = deps;
  const app = express();
  const tokenIssuer = new StoreTokenIssuer(store, config.GLOBAL_DAILY_EARNING_CAP);

  // Per-IP sliding-window rate limiter for auth endpoints
  const authHits = new Map<string, number[]>();
  const authRateLimit: express.RequestHandler = (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const recent = (authHits.get(ip) ?? []).filter((ts) => now - ts < 60_000);
    if (recent.length >= 30) {
      res.status(429).json({
        code: "RATE_LIMITED",
        message: "Too many authentication requests; please retry shortly.",
        statusCode: 429,
      });
      return;
    }
    recent.push(now);
    authHits.set(ip, recent);
    next();
  };

  // Middleware
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ limit: "10mb", extended: true }));

  // CORS
  const corsOrigins = config.CORS_ORIGIN.split(",").map((o) => o.trim());
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && corsOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Partner-Key");
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
    } else {
      next();
    }
  });

  const requireUser = asyncHandler(async (req, _res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new UnauthorizedError("Missing Bearer authorization token");
    }
    const token = authHeader.slice(7).trim();
    req.user = verifyAccessToken(token, config.JWT_SECRET);
    next();
  });

  const requireAdmin = asyncHandler(async (req, _res, next) => {
    if (!req.user) {
      throw new UnauthorizedError("Authentication required");
    }
    if (req.user.role !== "admin") {
      throw new ForbiddenError("Admin role required");
    }
    next();
  });

  const requireUserOrPartner = (requiredScope: PartnerScope): express.RequestHandler =>
    asyncHandler(async (req, res, next) => {
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        req.user = verifyAccessToken(authHeader.slice(7).trim(), config.JWT_SECRET);
        next();
        return;
      }

      const partnerKey = req.headers["x-partner-key"];
      if (typeof partnerKey === "string" && partnerKey.trim().length > 0) {
        const keyRecord = await store.findApiKeyByHash(hashApiKey(partnerKey.trim()));
        if (!keyRecord || keyRecord.revokedAt || keyRecord.expiresAt <= new Date()) {
          throw new UnauthorizedError("Invalid, revoked, or expired partner API key");
        }
        if (keyRecord.partner.status !== "active") {
          throw new ForbiddenError("Partner account is not active");
        }

        let scopes: string[] = [];
        try {
          const parsed = JSON.parse(keyRecord.scopes);
          if (Array.isArray(parsed)) scopes = parsed.map(String);
        } catch {
          scopes = [];
        }

        if (!hasScope(scopes, requiredScope)) {
          await store.createAuditLog({
            partnerId: keyRecord.partner.id,
            route: req.path,
            method: req.method,
            scope: requiredScope,
            statusCode: 403,
          });
          throw new ForbiddenError(`Partner lacks required scope: ${requiredScope}`);
        }

        req.partner = {
          id: keyRecord.partner.id,
          name: keyRecord.partner.name,
          scopes,
        };
        res.on("finish", () => {
          void store.createAuditLog({
            partnerId: keyRecord.partner.id,
            route: req.path,
            method: req.method,
            scope: requiredScope,
            statusCode: res.statusCode,
          });
        });
        next();
        return;
      }

      throw new UnauthorizedError("Provide Bearer token or X-Partner-Key");
    });

  // ── Health ───────────────────────────────────────────────────────────────────
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // ── Auth Routes (/auth/register, /auth/login) ───────────────────────────────
  app.post(
    "/auth/register",
    authRateLimit,
    asyncHandler(async (req, res) => {
      const input = parseBody(registerSchema, req.body);
      const email = input.email.toLowerCase();
      const existing = await store.findUserByEmail(email);
      if (existing) {
        throw new ConflictError("Email is already registered");
      }

      const role: "user" | "admin" =
        email === config.ADMIN_EMAIL.toLowerCase() ? "admin" : "user";
      const user = await store.createUser({
        email,
        name: input.name ?? null,
        password: hashPassword(input.password),
        role,
      });

      const token = signAccessToken(
        { userId: user.id, email: user.email, role: role },
        config.JWT_SECRET,
        config.JWT_EXPIRY,
      );

      res.status(201).json({
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          createdAt: user.createdAt,
        },
      });
    }),
  );

  app.post(
    "/auth/login",
    authRateLimit,
    asyncHandler(async (req, res) => {
      const input = parseBody(loginSchema, req.body);
      const email = input.email.toLowerCase();
      const user = await store.findUserByEmail(email);
      if (!user || !verifyPassword(input.password, user.password)) {
        throw new UnauthorizedError("Invalid email or password");
      }

      const role: "user" | "admin" = user.role === "admin" ? "admin" : "user";
      const token = signAccessToken(
        { userId: user.id, email: user.email, role },
        config.JWT_SECRET,
        config.JWT_EXPIRY,
      );

      res.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role,
        },
      });
    }),
  );

  // ── Track Routes (/tracks, /tracks/:id, /tracks/:id/listen/*) ───────────────
  app.get(
    "/tracks",
    requireUserOrPartner("tracks:read"),
    asyncHandler(async (req, res) => {
      const tracks = await store.listTracks(parseLimit(req.query.limit));
      res.json({ tracks });
    }),
  );

  app.post(
    "/tracks",
    requireUser,
    asyncHandler(async (req, res) => {
      const input = parseBody(createTrackSchema, req.body);
      const track = await store.createTrack({
        userId: req.user!.userId,
        title: input.title,
        artist: input.artist,
        duration: input.duration,
        fileUrl: input.fileUrl ?? null,
      });
      res.status(201).json({ track });
    }),
  );

  app.get(
    "/tracks/:id",
    requireUserOrPartner("tracks:read"),
    asyncHandler(async (req, res) => {
      const track = await store.findTrackById(req.params.id);
      if (!track) {
        throw new NotFoundError("Track", req.params.id);
      }
      res.json({ track });
    }),
  );

  app.post(
    "/tracks/:id/listen/start",
    requireUser,
    asyncHandler(async (req, res) => {
      const track = await store.findTrackById(req.params.id);
      if (!track) {
        throw new NotFoundError("Track", req.params.id);
      }
      const event = await store.createListenEvent({
        userId: req.user!.userId,
        trackId: track.id,
        startedAt: new Date(),
      });
      res.status(201).json({ listenEvent: event });
    }),
  );

  app.post(
    "/tracks/:id/listen/complete",
    requireUser,
    asyncHandler(async (req, res) => {
      const input = parseBody(completeListenSchema, req.body);
      const track = await store.findTrackById(req.params.id);
      if (!track) {
        throw new NotFoundError("Track", req.params.id);
      }
      const listenEvent = await store.findListenEventById(input.listenEventId);
      if (!listenEvent || listenEvent.trackId !== track.id) {
        throw new NotFoundError("ListenEvent", input.listenEventId);
      }
      if (listenEvent.userId !== req.user!.userId) {
        throw new ForbiddenError("Cannot complete another user's listen event");
      }

      const completed = await store.completeListenEvent(
        listenEvent.id,
        new Date(),
        input.duration,
      );

      // Minimum qualifying listen threshold: >= 30s or >= 50% of track duration
      const minThreshold = Math.min(30, Math.ceil(track.duration * 0.5));
      if (input.duration < minThreshold) {
        res.json({
          listenEvent: completed,
          reward: { awarded: false, reason: "Listen duration below reward threshold" },
        });
        return;
      }

      const totalReward = config.LISTEN_REWARD_AMOUNT;
      const artistShare =
        track.userId !== req.user!.userId
          ? Math.floor((totalReward * config.ARTIST_SHARE_PERCENT) / 100)
          : 0;
      const listenerShare = totalReward - artistShare;

      const listenerReward = await tokenIssuer.issue({
        userId: req.user!.userId,
        amount: listenerShare,
        reason: "listen",
        sourceId: track.id,
        idempotencyKey: `listen:${listenEvent.id}:listener`,
      });

      let artistReward = null;
      if (artistShare > 0) {
        artistReward = await tokenIssuer.issue({
          userId: track.userId,
          amount: artistShare,
          reason: "listen",
          sourceId: track.id,
          idempotencyKey: `listen:${listenEvent.id}:artist`,
        });
      }

      res.json({
        listenEvent: completed,
        reward: {
          awarded: listenerReward.amount > 0,
          listener: listenerReward,
          artist: artistReward,
        },
      });
    }),
  );

  // ── Post Routes (/posts, /posts/:id) ────────────────────────────────────────
  app.get(
    "/posts",
    requireUserOrPartner("posts:read"),
    asyncHandler(async (req, res) => {
      const posts = await store.listPosts(parseLimit(req.query.limit));
      res.json({ posts });
    }),
  );

  app.post(
    "/posts",
    requireUser,
    asyncHandler(async (req, res) => {
      const input = parseBody(createPostSchema, req.body);
      const imageHash =
        input.imageHash?.toLowerCase() ??
        crypto.createHash("sha256").update(input.imageUrl).digest("hex");

      const duplicate = await store.findPostByImageHash(imageHash);
      if (duplicate) {
        throw new ConflictError("Duplicate image detected", { existingPostId: duplicate.id });
      }

      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);
      const postsToday = await store.countUserPostsSince(req.user!.userId, startOfDay);
      if (postsToday >= config.DAILY_POST_CAP) {
        throw new ForbiddenError(`Daily post cap (${config.DAILY_POST_CAP}) reached`);
      }

      const post = await store.createPost({
        userId: req.user!.userId,
        caption: input.caption ?? null,
        imageUrl: input.imageUrl,
        imageHash,
      });

      const reward = await tokenIssuer.issue({
        userId: req.user!.userId,
        amount: config.POST_REWARD_AMOUNT,
        reason: "post",
        sourceId: post.id,
        idempotencyKey: `post:${post.id}`,
      });

      res.status(201).json({ post, reward });
    }),
  );

  app.get(
    "/posts/:id",
    requireUserOrPartner("posts:read"),
    asyncHandler(async (req, res) => {
      const post = await store.findPostById(req.params.id);
      if (!post) {
        throw new NotFoundError("Post", req.params.id);
      }
      res.json({ post });
    }),
  );

  // ── Reward Routes (/me/balance, /me/ledger) — strictly user-only ────────────
  app.get(
    "/me/balance",
    requireUser,
    asyncHandler(async (req, res) => {
      const balance = await tokenIssuer.getBalance(req.user!.userId);
      res.json({ userId: req.user!.userId, balance, unit: "UTC" });
    }),
  );

  app.get(
    "/me/ledger",
    requireUser,
    asyncHandler(async (req, res) => {
      const entries = await store.listLedgerEntries(
        req.user!.userId,
        parseLimit(req.query.limit),
      );
      const balance = await tokenIssuer.getBalance(req.user!.userId);
      res.json({ userId: req.user!.userId, balance, entries });
    }),
  );

  // ── Admin Partner Routes (/admin/partners/*) ────────────────────────────────
  app.get(
    "/admin/partners",
    requireUser,
    requireAdmin,
    asyncHandler(async (_req, res) => {
      const partners = await store.listPartners();
      res.json({ partners });
    }),
  );

  app.post(
    "/admin/partners",
    requireUser,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const input = parseBody(createPartnerSchema, req.body);
      const existing = await store.findPartnerByName(input.name);
      if (existing) {
        throw new ConflictError(`Partner '${input.name}' already exists`);
      }
      const partner = await store.createPartner({
        name: input.name,
        kind: input.kind,
        description: input.description ?? null,
        ownerContact: input.ownerContact ?? null,
        status: input.status ?? "pending",
      });
      res.status(201).json({ partner, defaultScopes: getDefaultScopes() });
    }),
  );

  app.patch(
    "/admin/partners/:id/status",
    requireUser,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const input = parseBody(updatePartnerStatusSchema, req.body);
      const partner = await store.findPartnerById(req.params.id);
      if (!partner) {
        throw new NotFoundError("Partner", req.params.id);
      }
      const updated = await store.updatePartnerStatus(partner.id, input.status);
      res.json({ partner: updated });
    }),
  );

  app.post(
    "/admin/partners/:id/keys",
    requireUser,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const input = parseBody(createPartnerKeySchema, req.body);
      const partner = await store.findPartnerById(req.params.id);
      if (!partner) {
        throw new NotFoundError("Partner", req.params.id);
      }
      const scopes = input.scopes ?? getDefaultScopes();
      if (!validateScopes(scopes)) {
        throw new ForbiddenError("Requested scopes include forbidden partner actions");
      }

      const { rawKey, hashedKey } = generatePartnerApiKey();
      const expiryDays = input.expiresInDays ?? config.API_KEY_EXPIRY_DAYS;
      const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000);
      const keyRecord = await store.createApiKey({
        partnerId: partner.id,
        hashedKey,
        scopes: JSON.stringify(scopes),
        expiresAt,
      });

      res.status(201).json({
        apiKey: {
          id: keyRecord.id,
          partnerId: partner.id,
          key: rawKey,
          scopes,
          expiresAt: keyRecord.expiresAt,
        },
      });
    }),
  );

  app.delete(
    "/admin/partners/:id/keys/:keyId",
    requireUser,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const keyRecord = await store.findApiKeyById(req.params.keyId);
      if (!keyRecord || keyRecord.partnerId !== req.params.id) {
        throw new NotFoundError("ApiKey", req.params.keyId);
      }
      const revoked = await store.revokeApiKey(keyRecord.id, new Date());
      res.json({ apiKey: { id: revoked.id, revokedAt: revoked.revokedAt } });
    }),
  );

  app.get(
    "/admin/partners/:id/audit-logs",
    requireUser,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const partner = await store.findPartnerById(req.params.id);
      if (!partner) {
        throw new NotFoundError("Partner", req.params.id);
      }
      const auditLogs = await store.listAuditLogs(partner.id, parseLimit(req.query.limit));
      res.json({ partnerId: partner.id, auditLogs });
    }),
  );

  // ── 404 handler ─────────────────────────────────────────────────────────────
  app.use((req, res) => {
    res.status(404).json({
      code: "NOT_FOUND",
      message: `Route ${req.method} ${req.path} not found`,
      statusCode: 404,
    });
  });

  // ── Error handler ───────────────────────────────────────────────────────────
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (err instanceof AppError) {
        res.status(err.statusCode).json({
          code: err.code,
          message: err.message,
          statusCode: err.statusCode,
          details: err.details,
        });
        return;
      }

      console.error("Unhandled error:", err);
      res.status(500).json({
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
        statusCode: 500,
      });
    },
  );

  return app;
}
