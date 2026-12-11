import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import type { Config } from "./config/index.js";
import { createInMemoryStore } from "./db/store.js";

const TEST_CONFIG: Config = {
  NODE_ENV: "test",
  PORT: 0,
  API_BASE_URL: "http://127.0.0.1",
  DATABASE_URL: "file:./test.db",
  JWT_SECRET: "test-jwt-secret-bringin-it-home-2026-minimum-32-chars",
  JWT_EXPIRY: "1h",
  CORS_ORIGIN: "http://localhost:3000",
  STORAGE_PATH: "./uploads",
  LISTEN_REWARD_AMOUNT: 100,
  ARTIST_SHARE_PERCENT: 30,
  POST_REWARD_AMOUNT: 50,
  DAILY_POST_CAP: 2,
  GLOBAL_DAILY_EARNING_CAP: 1000,
  API_KEY_EXPIRY_DAYS: 90,
  ADMIN_EMAIL: "admin@bringin.test",
  ADMIN_PASSWORD: "AdminPassword123!",
};

describe("Bringin' It Home REST API integration", () => {
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    const app = createApp({ config: TEST_CONFIG, store: createInMemoryStore() });
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  async function req(
    path: string,
    opts: { method?: string; token?: string; partnerKey?: string; body?: unknown } = {},
  ) {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;
    if (opts.partnerKey) headers["X-Partner-Key"] = opts.partnerKey;

    const res = await fetch(`${baseUrl}${path}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const json = await res.json();
    return { status: res.status, body: json };
  }

  it("handles health check, registration, duplicate email rejection, and login", async () => {
    const health = await req("/health");
    expect(health.status).toBe(200);
    expect(health.body.status).toBe("ok");

    const reg = await req("/auth/register", {
      method: "POST",
      body: { email: "artist@example.com", password: "Password123!", name: "Artist" },
    });
    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeTruthy();
    expect(reg.body.user.role).toBe("user");

    const dup = await req("/auth/register", {
      method: "POST",
      body: { email: "artist@example.com", password: "Password123!" },
    });
    expect(dup.status).toBe(409);

    const badLogin = await req("/auth/login", {
      method: "POST",
      body: { email: "artist@example.com", password: "wrong" },
    });
    expect(badLogin.status).toBe(401);

    const okLogin = await req("/auth/login", {
      method: "POST",
      body: { email: "artist@example.com", password: "Password123!" },
    });
    expect(okLogin.status).toBe(200);
    expect(okLogin.body.token).toBeTruthy();
  });

  it("creates tracks, awards idempotent listen rewards with artist split, and exposes /me/balance & /me/ledger", async () => {
    const artist = await req("/auth/register", {
      method: "POST",
      body: { email: "creator@example.com", password: "Password123!", name: "Creator" },
    });
    const listener = await req("/auth/register", {
      method: "POST",
      body: { email: "fan@example.com", password: "Password123!", name: "Fan" },
    });

    const createdTrack = await req("/tracks", {
      method: "POST",
      token: artist.body.token,
      body: { title: "Solar Horizon", artist: "Creator", duration: 180 },
    });
    expect(createdTrack.status).toBe(201);
    const trackId = createdTrack.body.track.id;

    const listRes = await req("/tracks", { token: listener.body.token });
    expect(listRes.status).toBe(200);
    expect(listRes.body.tracks).toHaveLength(1);

    const startRes = await req(`/tracks/${trackId}/listen/start`, {
      method: "POST",
      token: listener.body.token,
    });
    expect(startRes.status).toBe(201);
    const listenEventId = startRes.body.listenEvent.id;

    // Complete listen (100 UTC total: 70 listener / 30 artist)
    const complete1 = await req(`/tracks/${trackId}/listen/complete`, {
      method: "POST",
      token: listener.body.token,
      body: { listenEventId, duration: 90 },
    });
    expect(complete1.status).toBe(200);
    expect(complete1.body.reward.listener.amount).toBe(70);
    expect(complete1.body.reward.artist.amount).toBe(30);

    // Re-submitting completion is idempotent — no double credit
    const complete2 = await req(`/tracks/${trackId}/listen/complete`, {
      method: "POST",
      token: listener.body.token,
      body: { listenEventId, duration: 90 },
    });
    expect(complete2.status).toBe(200);

    const fanBal = await req("/me/balance", { token: listener.body.token });
    expect(fanBal.body.balance).toBe(70);

    const artistLedger = await req("/me/ledger", { token: artist.body.token });
    expect(artistLedger.body.balance).toBe(30);
    expect(artistLedger.body.entries).toHaveLength(1);
  });

  it("enforces image SHA-256 deduplication and daily post cap", async () => {
    const user = await req("/auth/register", {
      method: "POST",
      body: { email: "poster@example.com", password: "Password123!" },
    });

    const p1 = await req("/posts", {
      method: "POST",
      token: user.body.token,
      body: { caption: "First", imageUrl: "https://cdn.example.com/1.png" },
    });
    expect(p1.status).toBe(201);
    expect(p1.body.reward.amount).toBe(50);

    const dup = await req("/posts", {
      method: "POST",
      token: user.body.token,
      body: { caption: "Dup", imageUrl: "https://cdn.example.com/1.png" },
    });
    expect(dup.status).toBe(409);

    const p2 = await req("/posts", {
      method: "POST",
      token: user.body.token,
      body: { caption: "Second", imageUrl: "https://cdn.example.com/2.png" },
    });
    expect(p2.status).toBe(201);

    // DAILY_POST_CAP is 2 in TEST_CONFIG
    const p3 = await req("/posts", {
      method: "POST",
      token: user.body.token,
      body: { caption: "Over cap", imageUrl: "https://cdn.example.com/3.png" },
    });
    expect(p3.status).toBe(403);
  });

  it("enforces admin RBAC, least-privilege partner keys, audit logging, and key revocation", async () => {
    const regular = await req("/auth/register", {
      method: "POST",
      body: { email: "regular@example.com", password: "Password123!" },
    });
    const admin = await req("/auth/register", {
      method: "POST",
      body: { email: TEST_CONFIG.ADMIN_EMAIL, password: TEST_CONFIG.ADMIN_PASSWORD },
    });
    expect(admin.body.user.role).toBe("admin");

    const forbiddenAdmin = await req("/admin/partners", { token: regular.body.token });
    expect(forbiddenAdmin.status).toBe(403);

    const partnerRes = await req("/admin/partners", {
      method: "POST",
      token: admin.body.token,
      body: { name: "Gemini Curator", kind: "ai", status: "active" },
    });
    expect(partnerRes.status).toBe(201);
    const partnerId = partnerRes.body.partner.id;

    // Forbidden scopes must be rejected
    const badScope = await req(`/admin/partners/${partnerId}/keys`, {
      method: "POST",
      token: admin.body.token,
      body: { scopes: ["tracks:read", "tokens:mint"] },
    });
    expect(badScope.status).toBe(403);

    // Valid read-only key
    const keyRes = await req(`/admin/partners/${partnerId}/keys`, {
      method: "POST",
      token: admin.body.token,
      body: { scopes: ["tracks:read"] },
    });
    expect(keyRes.status).toBe(201);
    const { id: keyId, key: rawKey } = keyRes.body.apiKey;

    // Partner can read tracks
    const readTracks = await req("/tracks", { partnerKey: rawKey });
    expect(readTracks.status).toBe(200);

    // Partner cannot read posts (missing posts:read scope)
    const readPosts = await req("/posts", { partnerKey: rawKey });
    expect(readPosts.status).toBe(403);

    // Partner cannot access user balances
    const readBalance = await req("/me/balance", { partnerKey: rawKey });
    expect(readBalance.status).toBe(401);

    // Audit logs recorded
    const logs = await req(`/admin/partners/${partnerId}/audit-logs`, {
      token: admin.body.token,
    });
    expect(logs.status).toBe(200);
    expect(logs.body.auditLogs.length).toBeGreaterThanOrEqual(2);

    // Revoking key immediately blocks further access
    const revoke = await req(`/admin/partners/${partnerId}/keys/${keyId}`, {
      method: "DELETE",
      token: admin.body.token,
    });
    expect(revoke.status).toBe(200);

    const afterRevoke = await req("/tracks", { partnerKey: rawKey });
    expect(afterRevoke.status).toBe(401);
  });
});
