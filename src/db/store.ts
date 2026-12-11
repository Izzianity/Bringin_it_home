import crypto from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export interface UserRecord {
  id: string;
  email: string;
  name: string | null;
  password: string;
  role: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface TrackRecord {
  id: string;
  userId: string;
  title: string;
  artist: string;
  duration: number;
  fileUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListenEventRecord {
  id: string;
  userId: string;
  trackId: string;
  startedAt: Date;
  endedAt: Date | null;
  duration: number;
  createdAt: Date;
}

export interface PostRecord {
  id: string;
  userId: string;
  caption: string | null;
  imageUrl: string;
  imageHash: string;
  createdAt: Date;
}

export interface LedgerRecord {
  id: string;
  userId: string;
  amount: number;
  reason: string;
  sourceId: string;
  idempotencyKey: string;
  createdAt: Date;
}

export interface PartnerRecord {
  id: string;
  name: string;
  kind: string;
  description: string | null;
  ownerContact: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ApiKeyRecord {
  id: string;
  partnerId: string;
  hashedKey: string;
  scopes: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface PartnerAuditLogRecord {
  id: string;
  partnerId: string;
  route: string;
  method: string;
  scope: string;
  statusCode: number;
  timestamp: Date;
}

export interface AppStore {
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  createUser(data: { email: string; name?: string | null; password: string; role?: string }): Promise<UserRecord>;

  listTracks(limit: number): Promise<TrackRecord[]>;
  findTrackById(id: string): Promise<TrackRecord | null>;
  createTrack(data: { userId: string; title: string; artist: string; duration: number; fileUrl?: string | null }): Promise<TrackRecord>;

  createListenEvent(data: { userId: string; trackId: string; startedAt: Date }): Promise<ListenEventRecord>;
  findListenEventById(id: string): Promise<ListenEventRecord | null>;
  completeListenEvent(id: string, endedAt: Date, duration: number): Promise<ListenEventRecord>;

  listPosts(limit: number): Promise<PostRecord[]>;
  findPostById(id: string): Promise<PostRecord | null>;
  findPostByImageHash(imageHash: string): Promise<PostRecord | null>;
  countUserPostsSince(userId: string, since: Date): Promise<number>;
  createPost(data: { userId: string; caption?: string | null; imageUrl: string; imageHash: string }): Promise<PostRecord>;

  findLedgerByIdempotencyKey(idempotencyKey: string): Promise<LedgerRecord | null>;
  createLedgerEntry(data: { userId: string; amount: number; reason: string; sourceId: string; idempotencyKey: string }): Promise<LedgerRecord>;
  sumLedgerBalance(userId: string): Promise<number>;
  sumLedgerSince(userId: string, since: Date): Promise<number>;
  listLedgerEntries(userId: string, limit: number): Promise<LedgerRecord[]>;

  listPartners(): Promise<PartnerRecord[]>;
  findPartnerById(id: string): Promise<PartnerRecord | null>;
  findPartnerByName(name: string): Promise<PartnerRecord | null>;
  createPartner(data: { name: string; kind: string; description?: string | null; ownerContact?: string | null; status?: string }): Promise<PartnerRecord>;
  updatePartnerStatus(id: string, status: string): Promise<PartnerRecord>;

  createApiKey(data: { partnerId: string; hashedKey: string; scopes: string; expiresAt: Date }): Promise<ApiKeyRecord>;
  findApiKeyByHash(hashedKey: string): Promise<(ApiKeyRecord & { partner: PartnerRecord }) | null>;
  findApiKeyById(id: string): Promise<ApiKeyRecord | null>;
  revokeApiKey(id: string, revokedAt: Date): Promise<ApiKeyRecord>;

  createAuditLog(data: { partnerId: string; route: string; method: string; scope: string; statusCode: number }): Promise<PartnerAuditLogRecord>;
  listAuditLogs(partnerId: string, limit: number): Promise<PartnerAuditLogRecord[]>;
}

export function createPrismaStore(prisma: PrismaClient): AppStore {
  return {
    findUserByEmail: (email) => prisma.user.findUnique({ where: { email } }),
    findUserById: (id) => prisma.user.findUnique({ where: { id } }),
    createUser: (data) =>
      prisma.user.create({
        data: {
          email: data.email,
          name: data.name ?? null,
          password: data.password,
          role: data.role ?? "user",
        },
      }),

    listTracks: (limit) => prisma.track.findMany({ orderBy: { createdAt: "desc" }, take: limit }),
    findTrackById: (id) => prisma.track.findUnique({ where: { id } }),
    createTrack: (data) =>
      prisma.track.create({
        data: {
          userId: data.userId,
          title: data.title,
          artist: data.artist,
          duration: data.duration,
          fileUrl: data.fileUrl ?? null,
        },
      }),

    createListenEvent: (data) =>
      prisma.listenEvent.create({
        data: {
          userId: data.userId,
          trackId: data.trackId,
          startedAt: data.startedAt,
        },
      }),
    findListenEventById: (id) => prisma.listenEvent.findUnique({ where: { id } }),
    completeListenEvent: (id, endedAt, duration) =>
      prisma.listenEvent.update({ where: { id }, data: { endedAt, duration } }),

    listPosts: (limit) => prisma.post.findMany({ orderBy: { createdAt: "desc" }, take: limit }),
    findPostById: (id) => prisma.post.findUnique({ where: { id } }),
    findPostByImageHash: (imageHash) => prisma.post.findUnique({ where: { imageHash } }),
    countUserPostsSince: (userId, since) =>
      prisma.post.count({ where: { userId, createdAt: { gte: since } } }),
    createPost: (data) =>
      prisma.post.create({
        data: {
          userId: data.userId,
          caption: data.caption ?? null,
          imageUrl: data.imageUrl,
          imageHash: data.imageHash,
        },
      }),

    findLedgerByIdempotencyKey: (idempotencyKey) =>
      prisma.tokenLedger.findUnique({ where: { idempotencyKey } }),
    createLedgerEntry: (data) => prisma.tokenLedger.create({ data }),
    sumLedgerBalance: async (userId) => {
      const res = await prisma.tokenLedger.aggregate({
        where: { userId },
        _sum: { amount: true },
      });
      return res._sum.amount ?? 0;
    },
    sumLedgerSince: async (userId, since) => {
      const res = await prisma.tokenLedger.aggregate({
        where: { userId, createdAt: { gte: since } },
        _sum: { amount: true },
      });
      return res._sum.amount ?? 0;
    },
    listLedgerEntries: (userId, limit) =>
      prisma.tokenLedger.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: limit,
      }),

    listPartners: () => prisma.partner.findMany({ orderBy: { createdAt: "desc" } }),
    findPartnerById: (id) => prisma.partner.findUnique({ where: { id } }),
    findPartnerByName: (name) => prisma.partner.findUnique({ where: { name } }),
    createPartner: (data) =>
      prisma.partner.create({
        data: {
          name: data.name,
          kind: data.kind,
          description: data.description ?? null,
          ownerContact: data.ownerContact ?? null,
          status: data.status ?? "pending",
        },
      }),
    updatePartnerStatus: (id, status) =>
      prisma.partner.update({ where: { id }, data: { status } }),

    createApiKey: (data) => prisma.apiKey.create({ data }),
    findApiKeyByHash: (hashedKey) =>
      prisma.apiKey.findUnique({ where: { hashedKey }, include: { partner: true } }),
    findApiKeyById: (id) => prisma.apiKey.findUnique({ where: { id } }),
    revokeApiKey: (id, revokedAt) =>
      prisma.apiKey.update({ where: { id }, data: { revokedAt } }),

    createAuditLog: (data) => prisma.partnerAuditLog.create({ data }),
    listAuditLogs: (partnerId, limit) =>
      prisma.partnerAuditLog.findMany({
        where: { partnerId },
        orderBy: { timestamp: "desc" },
        take: limit,
      }),
  };
}

export function createInMemoryStore(): AppStore {
  const users: UserRecord[] = [];
  const tracks: TrackRecord[] = [];
  const listens: ListenEventRecord[] = [];
  const posts: PostRecord[] = [];
  const ledger: LedgerRecord[] = [];
  const partners: PartnerRecord[] = [];
  const apiKeys: ApiKeyRecord[] = [];
  const auditLogs: PartnerAuditLogRecord[] = [];
  const nextId = (prefix: string) => `${prefix}_${crypto.randomBytes(6).toString("hex")}`;

  return {
    async findUserByEmail(email) {
      return users.find((u) => u.email === email) ?? null;
    },
    async findUserById(id) {
      return users.find((u) => u.id === id) ?? null;
    },
    async createUser(data) {
      const now = new Date();
      const rec: UserRecord = {
        id: nextId("usr"),
        email: data.email,
        name: data.name ?? null,
        password: data.password,
        role: data.role ?? "user",
        createdAt: now,
        updatedAt: now,
      };
      users.push(rec);
      return rec;
    },

    async listTracks(limit) {
      return [...tracks].reverse().slice(0, limit);
    },
    async findTrackById(id) {
      return tracks.find((t) => t.id === id) ?? null;
    },
    async createTrack(data) {
      const now = new Date();
      const rec: TrackRecord = {
        id: nextId("trk"),
        userId: data.userId,
        title: data.title,
        artist: data.artist,
        duration: data.duration,
        fileUrl: data.fileUrl ?? null,
        createdAt: now,
        updatedAt: now,
      };
      tracks.push(rec);
      return rec;
    },

    async createListenEvent(data) {
      const rec: ListenEventRecord = {
        id: nextId("lst"),
        userId: data.userId,
        trackId: data.trackId,
        startedAt: data.startedAt,
        endedAt: null,
        duration: 0,
        createdAt: new Date(),
      };
      listens.push(rec);
      return rec;
    },
    async findListenEventById(id) {
      return listens.find((l) => l.id === id) ?? null;
    },
    async completeListenEvent(id, endedAt, duration) {
      const rec = listens.find((l) => l.id === id);
      if (!rec) throw new Error("Listen event not found");
      rec.endedAt = endedAt;
      rec.duration = duration;
      return rec;
    },

    async listPosts(limit) {
      return [...posts].reverse().slice(0, limit);
    },
    async findPostById(id) {
      return posts.find((p) => p.id === id) ?? null;
    },
    async findPostByImageHash(imageHash) {
      return posts.find((p) => p.imageHash === imageHash) ?? null;
    },
    async countUserPostsSince(userId, since) {
      return posts.filter((p) => p.userId === userId && p.createdAt >= since).length;
    },
    async createPost(data) {
      const rec: PostRecord = {
        id: nextId("pst"),
        userId: data.userId,
        caption: data.caption ?? null,
        imageUrl: data.imageUrl,
        imageHash: data.imageHash,
        createdAt: new Date(),
      };
      posts.push(rec);
      return rec;
    },

    async findLedgerByIdempotencyKey(idempotencyKey) {
      return ledger.find((e) => e.idempotencyKey === idempotencyKey) ?? null;
    },
    async createLedgerEntry(data) {
      const rec: LedgerRecord = {
        id: nextId("led"),
        userId: data.userId,
        amount: data.amount,
        reason: data.reason,
        sourceId: data.sourceId,
        idempotencyKey: data.idempotencyKey,
        createdAt: new Date(),
      };
      ledger.push(rec);
      return rec;
    },
    async sumLedgerBalance(userId) {
      return ledger.filter((e) => e.userId === userId).reduce((s, e) => s + e.amount, 0);
    },
    async sumLedgerSince(userId, since) {
      return ledger
        .filter((e) => e.userId === userId && e.createdAt >= since)
        .reduce((s, e) => s + e.amount, 0);
    },
    async listLedgerEntries(userId, limit) {
      return [...ledger]
        .filter((e) => e.userId === userId)
        .reverse()
        .slice(0, limit);
    },

    async listPartners() {
      return [...partners].reverse();
    },
    async findPartnerById(id) {
      return partners.find((p) => p.id === id) ?? null;
    },
    async findPartnerByName(name) {
      return partners.find((p) => p.name === name) ?? null;
    },
    async createPartner(data) {
      const now = new Date();
      const rec: PartnerRecord = {
        id: nextId("prt"),
        name: data.name,
        kind: data.kind,
        description: data.description ?? null,
        ownerContact: data.ownerContact ?? null,
        status: data.status ?? "pending",
        createdAt: now,
        updatedAt: now,
      };
      partners.push(rec);
      return rec;
    },
    async updatePartnerStatus(id, status) {
      const rec = partners.find((p) => p.id === id);
      if (!rec) throw new Error("Partner not found");
      rec.status = status;
      rec.updatedAt = new Date();
      return rec;
    },

    async createApiKey(data) {
      const rec: ApiKeyRecord = {
        id: nextId("key"),
        partnerId: data.partnerId,
        hashedKey: data.hashedKey,
        scopes: data.scopes,
        expiresAt: data.expiresAt,
        revokedAt: null,
        createdAt: new Date(),
      };
      apiKeys.push(rec);
      return rec;
    },
    async findApiKeyByHash(hashedKey) {
      const key = apiKeys.find((k) => k.hashedKey === hashedKey);
      if (!key) return null;
      const partner = partners.find((p) => p.id === key.partnerId);
      if (!partner) return null;
      return { ...key, partner };
    },
    async findApiKeyById(id) {
      return apiKeys.find((k) => k.id === id) ?? null;
    },
    async revokeApiKey(id, revokedAt) {
      const key = apiKeys.find((k) => k.id === id);
      if (!key) throw new Error("API key not found");
      key.revokedAt = revokedAt;
      return key;
    },

    async createAuditLog(data) {
      const rec: PartnerAuditLogRecord = {
        id: nextId("aud"),
        partnerId: data.partnerId,
        route: data.route,
        method: data.method,
        scope: data.scope,
        statusCode: data.statusCode,
        timestamp: new Date(),
      };
      auditLogs.push(rec);
      return rec;
    },
    async listAuditLogs(partnerId, limit) {
      return [...auditLogs]
        .filter((a) => a.partnerId === partnerId)
        .reverse()
        .slice(0, limit);
    },
  };
}
