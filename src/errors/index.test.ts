import { describe, expect, it } from "vitest";
import {
  AppError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "./index.js";

describe("errors/index", () => {
  it("constructs AppError with code, statusCode, message, and optional details", () => {
    const err = new AppError("CUSTOM_ERR", 418, "I am a teapot", { extra: true });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(AppError);
    expect(err.name).toBe("AppError");
    expect(err.code).toBe("CUSTOM_ERR");
    expect(err.statusCode).toBe(418);
    expect(err.message).toBe("I am a teapot");
    expect(err.details).toEqual({ extra: true });
  });

  it("constructs ValidationError with 400 status", () => {
    const err = new ValidationError("email is required", { field: "email" });
    expect(err).toBeInstanceOf(AppError);
    expect(err.name).toBe("ValidationError");
    expect(err.code).toBe("VALIDATION_ERROR");
    expect(err.statusCode).toBe(400);
    expect(err.details).toEqual({ field: "email" });
  });

  it("constructs NotFoundError with and without resource id", () => {
    const withId = new NotFoundError("Track", "trk_123");
    expect(withId.name).toBe("NotFoundError");
    expect(withId.code).toBe("NOT_FOUND");
    expect(withId.statusCode).toBe(404);
    expect(withId.message).toBe("Track with id trk_123 not found");

    const withoutId = new NotFoundError("Partner");
    expect(withoutId.message).toBe("Partner not found");
  });

  it("constructs UnauthorizedError, ForbiddenError, ConflictError, and InternalError with proper defaults", () => {
    const unauth = new UnauthorizedError();
    expect(unauth.code).toBe("UNAUTHORIZED");
    expect(unauth.statusCode).toBe(401);
    expect(unauth.message).toBe("Unauthorized");

    const forbidden = new ForbiddenError("Scope denied");
    expect(forbidden.code).toBe("FORBIDDEN");
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.message).toBe("Scope denied");

    const conflict = new ConflictError("Duplicate photo", { hash: "abc" });
    expect(conflict.code).toBe("CONFLICT");
    expect(conflict.statusCode).toBe(409);
    expect(conflict.details).toEqual({ hash: "abc" });

    const internal = new InternalError();
    expect(internal.code).toBe("INTERNAL_ERROR");
    expect(internal.statusCode).toBe(500);
    expect(internal.message).toBe("Internal server error");
  });
});
