import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiProviderRouting } from "@paperclipai/shared";
import { logger } from "../middleware/logger.js";
import { listGatewayModels, resetGatewayModelsCacheForTests } from "../services/gateway-models.js";

const key = "sk-gateway-unit-secret";
const routing = (overrides: Partial<AiProviderRouting> = {}): AiProviderRouting => ({
  kind: "gateway", protocol: "chat", baseUrl: "http://localhost:4000/v1/", auth: "bearer", models: [], ...overrides,
});
const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
const headersOf = (request: ReturnType<typeof vi.fn>) => (request.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;

function discover(request: typeof fetch, overrides: Partial<Parameters<typeof listGatewayModels>[0]> = {}) {
  return listGatewayModels({ connectionId: "conn-1", routing: routing(), harness: "opencode_local", credential: key, request, ...overrides });
}

describe("listGatewayModels", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetGatewayModelsCacheForTests();
    warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("parses the OpenAI format from <baseUrl>/models", async () => {
    const request = vi.fn(async () => json({ object: "list", data: [{ id: "gpt-4o" }, { id: "gpt-4o" }, { id: "" }, { id: 7 }, { id: "x".repeat(257) }] }));
    await expect(discover(request)).resolves.toEqual([{ id: "gpt-4o", label: "gpt-4o" }]);
    expect(request).toHaveBeenCalledWith("http://localhost:4000/v1/models", expect.objectContaining({ redirect: "error" }));
  });

  it("uses Anthropic display names as labels", async () => {
    const request = vi.fn(async () => json({ data: [{ id: "claude-sonnet-4", display_name: "Claude Sonnet 4" }, { id: "claude-haiku", display_name: " " }] }));
    await expect(discover(request)).resolves.toEqual([
      { id: "claude-sonnet-4", label: "Claude Sonnet 4" },
      { id: "claude-haiku", label: "claude-haiku" },
    ]);
  });

  it("sends bearer auth", async () => {
    const request = vi.fn(async () => json({ data: [] }));
    await discover(request);
    expect(headersOf(request)).toEqual({ Accept: "application/json", Authorization: `Bearer ${key}` });
  });

  it("sends x-api-key auth", async () => {
    const request = vi.fn(async () => json({ data: [] }));
    await discover(request, { routing: routing({ auth: "api_key" }) });
    expect(headersOf(request)).toEqual({ Accept: "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" });
  });

  it.each([
    ["auth none", { routing: routing({ auth: "none" }) }],
    ["empty key", { credential: "" }],
  ])("sends no auth for %s", async (_label, overrides) => {
    const request = vi.fn(async () => json({ data: [] }));
    await discover(request, overrides);
    expect(headersOf(request)).toEqual({ Accept: "application/json" });
  });

  it("returns [] for a non-OK response", async () => {
    const request = vi.fn(async () => json({ error: key }, { status: 401 }));
    await expect(discover(request)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith({ code: "gateway_models_http_401" }, expect.any(String));
  });

  it("returns [] for invalid JSON", async () => {
    const request = vi.fn(async () => new Response("not json"));
    await expect(discover(request)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith({ code: "gateway_models_invalid_response" }, expect.any(String));
  });

  it("returns [] on timeout", async () => {
    const request = vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); });
    await expect(discover(request)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith({ code: "gateway_models_timeout" }, expect.any(String));
  });

  it("returns [] on network failure", async () => {
    const request = vi.fn(async () => { throw new TypeError(`fetch failed for ${key}`); });
    await expect(discover(request)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith({ code: "gateway_models_request_failed" }, expect.any(String));
  });

  it("returns [] for an oversized body", async () => {
    const request = vi.fn(async () => new Response(`{"data":[],"pad":"${"x".repeat(1024 * 1024)}"}`));
    await expect(discover(request)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith({ code: "gateway_models_invalid_response" }, expect.any(String));
  });

  it("caches results within the TTL and refresh bypasses the cache", async () => {
    const request = vi.fn(async () => json({ data: [{ id: "m1" }] }));
    await discover(request);
    await discover(request);
    expect(request).toHaveBeenCalledTimes(1);
    await discover(request, { refresh: true });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("dedupes concurrent requests", async () => {
    const request = vi.fn(async () => json({ data: [{ id: "m1" }] }));
    await Promise.all([discover(request), discover(request)]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("misses the cache for a different credential", async () => {
    const request = vi.fn(async () => json({ data: [{ id: "m1" }] }));
    await discover(request);
    await discover(request, { credential: "sk-other" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not cache failures", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(json({}, { status: 500 }))
      .mockResolvedValueOnce(json({ data: [{ id: "m1" }] }));
    await expect(discover(request)).resolves.toEqual([]);
    await expect(discover(request)).resolves.toEqual([{ id: "m1", label: "m1" }]);
  });

  it("keeps the last list when a refresh fails", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(json({ data: [{ id: "m1" }] }))
      .mockResolvedValueOnce(json({}, { status: 503 }));
    await discover(request);
    await expect(discover(request, { refresh: true })).resolves.toEqual([{ id: "m1", label: "m1" }]);
  });

  it("logs a timeout while reading the body as a timeout", async () => {
    const body = new ReadableStream({ pull: (controller) => controller.error(new DOMException("timed out", "TimeoutError")) });
    const request = vi.fn(async () => new Response(body));
    await expect(discover(request)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith({ code: "gateway_models_timeout" }, expect.any(String));
  });

  it("does not call the gateway when discovery is turned off", async () => {
    vi.stubEnv("PAPERCLIP_GATEWAY_MODEL_DISCOVERY", "off");
    try {
      const request = vi.fn(async () => json({ data: [{ id: "m1" }] }));
      await expect(discover(request)).resolves.toEqual([]);
      expect(request).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("never logs the key or the URL", async () => {
    for (const request of [
      vi.fn(async () => json({ error: key }, { status: 500 })),
      vi.fn(async () => { throw new Error(key); }),
      vi.fn(async () => new Response(`<${key}>`)),
    ]) {
      resetGatewayModelsCacheForTests();
      await discover(request);
    }
    const logged = JSON.stringify(warn.mock.calls);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(logged).not.toContain(key);
    expect(logged).not.toContain("localhost:4000");
  });
});
