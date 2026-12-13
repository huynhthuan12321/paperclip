import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { ApiError } from "./api-error";
import { describeError } from "./errors";

const notFound = new ApiError("Not found", 404, { error: "not_found" });

describe("describeError action titles", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("keeps the English action title", () => {
    expect(describeError(notFound, { action: "load agents" }).title).toBe("Couldn't load agents");
  });

  it("translates a known action and keeps a runtime-built one as written", async () => {
    await i18n.changeLanguage("vi");
    expect(describeError(notFound, { action: "load agents" }).title).toBe("Không thể tải agent");
    expect(describeError(notFound, { action: "load Acme accounts" }).title).toBe("Không thể load Acme accounts");
  });
});
