import { describe, expect, it } from "vitest";
import ru from "../../../messages/ru.json";
import { lossReasonKey } from "./reasons";

describe("lossReasonKey", () => {
  it("известные причины остаются как есть", () => {
    for (const reason of [
      "user_stopped",
      "muted",
      "device_error",
      "disconnected",
      "left",
      "permission_revoked",
    ]) {
      expect(lossReasonKey(reason)).toBe(reason);
    }
  });

  it("незнакомое и пустое сводится к unknown", () => {
    expect(lossReasonKey("something_new")).toBe("unknown");
    expect(lossReasonKey(null)).toBe("unknown");
    expect(lossReasonKey(undefined)).toBe("unknown");
  });

  it("для каждой причины есть перевод у респондента и у интервьюера", () => {
    for (const reason of Object.keys(ru.respondent.reason)) {
      expect(ru.room.reason).toHaveProperty(reason);
      expect(lossReasonKey(reason)).toBe(reason);
    }
  });
});
