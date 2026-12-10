import { describe, expect, it } from "vitest";
import type {
  IssueTokenInput,
  IssueTokenOutput,
  TokenIssuer,
} from "./token-issuer.js";

class InMemoryTokenIssuer implements TokenIssuer {
  private readonly byKey = new Map<string, IssueTokenOutput>();
  private readonly ledger: Array<IssueTokenInput & { ledgerEntryId: string }> = [];

  async issue(input: IssueTokenInput): Promise<IssueTokenOutput> {
    if (input.amount <= 0) {
      throw new Error("Token amount must be positive");
    }
    const existing = this.byKey.get(input.idempotencyKey);
    if (existing) {
      return existing;
    }

    const ledgerEntryId = `led_${this.ledger.length + 1}`;
    this.ledger.push({ ...input, ledgerEntryId });
    const output: IssueTokenOutput = {
      ledgerEntryId,
      amount: input.amount,
      reason: input.reason,
    };
    this.byKey.set(input.idempotencyKey, output);
    return output;
  }

  async getBalance(userId: string): Promise<number> {
    return this.ledger
      .filter((entry) => entry.userId === userId)
      .reduce((sum, entry) => sum + entry.amount, 0);
  }
}

describe("rewards/token-issuer contract", () => {
  it("issues listen and post rewards and sums user balances", async () => {
    const issuer: TokenIssuer = new InMemoryTokenIssuer();

    const listen = await issuer.issue({
      userId: "user_1",
      amount: 100,
      reason: "listen",
      sourceId: "track_1",
      idempotencyKey: "listen:user_1:track_1:2026-12-10",
    });

    const post = await issuer.issue({
      userId: "user_1",
      amount: 50,
      reason: "post",
      sourceId: "post_1",
      idempotencyKey: "post:user_1:post_1",
    });

    expect(listen).toEqual({ ledgerEntryId: "led_1", amount: 100, reason: "listen" });
    expect(post).toEqual({ ledgerEntryId: "led_2", amount: 50, reason: "post" });
    expect(await issuer.getBalance("user_1")).toBe(150);
    expect(await issuer.getBalance("user_2")).toBe(0);
  });

  it("enforces idempotency for duplicate idempotencyKey submissions", async () => {
    const issuer: TokenIssuer = new InMemoryTokenIssuer();
    const payload: IssueTokenInput = {
      userId: "user_1",
      amount: 100,
      reason: "listen",
      sourceId: "track_99",
      idempotencyKey: "listen:user_1:track_99:day1",
    };

    const first = await issuer.issue(payload);
    const second = await issuer.issue(payload);

    expect(second).toEqual(first);
    expect(await issuer.getBalance("user_1")).toBe(100);
  });
});
