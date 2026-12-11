import { ValidationError } from "../errors/index.js";
import type { AppStore } from "../db/store.js";
import type {
  IssueTokenInput,
  IssueTokenOutput,
  RewardReason,
  TokenIssuer,
} from "./token-issuer.js";

export class StoreTokenIssuer implements TokenIssuer {
  constructor(
    private readonly store: AppStore,
    private readonly globalDailyCap: number,
  ) {}

  async issue(input: IssueTokenInput): Promise<IssueTokenOutput> {
    if (!Number.isInteger(input.amount) || input.amount <= 0) {
      throw new ValidationError("Token amount must be a positive integer");
    }

    const existing = await this.store.findLedgerByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      return {
        ledgerEntryId: existing.id,
        amount: existing.amount,
        reason: existing.reason as RewardReason,
      };
    }

    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const earnedToday = await this.store.sumLedgerSince(input.userId, startOfDay);
    const remaining = Math.max(0, this.globalDailyCap - earnedToday);
    if (remaining <= 0) {
      return {
        ledgerEntryId: "capped",
        amount: 0,
        reason: input.reason,
      };
    }

    const grantAmount = Math.min(input.amount, remaining);
    const entry = await this.store.createLedgerEntry({
      userId: input.userId,
      amount: grantAmount,
      reason: input.reason,
      sourceId: input.sourceId,
      idempotencyKey: input.idempotencyKey,
    });

    return {
      ledgerEntryId: entry.id,
      amount: entry.amount,
      reason: entry.reason as RewardReason,
    };
  }

  async getBalance(userId: string): Promise<number> {
    return this.store.sumLedgerBalance(userId);
  }
}
