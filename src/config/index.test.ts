import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_ENV = { ...process.env };

const VALID_ENV = {
  NODE_ENV: "test",
  JWT_SECRET: "a-very-long-test-jwt-secret-at-least-32-chars",
  ADMIN_EMAIL: "admin@example.com",
  ADMIN_PASSWORD: "supersecurepassword",
};

describe("config/index", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV, ...VALID_ENV };
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("parses required environment variables and applies defaults", async () => {
    const { getConfig, rewards } = await import("./index.js");
    const config = getConfig();

    expect(config.NODE_ENV).toBe("test");
    expect(config.PORT).toBe(3000);
    expect(config.API_BASE_URL).toBe("http://localhost:3000");
    expect(config.DATABASE_URL).toBe("file:./dev.db");
    expect(config.JWT_SECRET).toBe(VALID_ENV.JWT_SECRET);
    expect(config.ADMIN_EMAIL).toBe(VALID_ENV.ADMIN_EMAIL);

    expect(rewards.listenAmount()).toBe(100);
    expect(rewards.artistSharePercent()).toBe(30);
    expect(rewards.postAmount()).toBe(50);
    expect(rewards.dailyPostCap()).toBe(10);
    expect(rewards.globalDailyEarningCap()).toBe(1000);
    expect(rewards.apiKeyExpiryDays()).toBe(90);
  });

  it("coerces numeric environment overrides and caches parsed config", async () => {
    process.env.PORT = "4100";
    process.env.LISTEN_REWARD_AMOUNT = "250";
    process.env.ARTIST_SHARE_PERCENT = "40";

    const { getConfig, rewards } = await import("./index.js");
    const first = getConfig();
    process.env.PORT = "9999";
    const second = getConfig();

    expect(first).toBe(second);
    expect(first.PORT).toBe(4100);
    expect(rewards.listenAmount()).toBe(250);
    expect(rewards.artistSharePercent()).toBe(40);
  });

  it("throws when JWT_SECRET is too short", async () => {
    process.env.JWT_SECRET = "short-secret";
    const { getConfig } = await import("./index.js");

    expect(() => getConfig()).toThrow();
  });

  it("throws when ADMIN_EMAIL is invalid or ARTIST_SHARE_PERCENT exceeds bounds", async () => {
    process.env.ADMIN_EMAIL = "not-an-email";
    const mod1 = await import("./index.js");
    expect(() => mod1.getConfig()).toThrow();

    vi.resetModules();
    process.env = {
      ...ORIGINAL_ENV,
      ...VALID_ENV,
      ARTIST_SHARE_PERCENT: "150",
    };
    const mod2 = await import("./index.js");
    expect(() => mod2.getConfig()).toThrow();
  });
});
