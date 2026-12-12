import { createHash } from "node:crypto";
import type { AdapterModel } from "@paperclipai/adapter-utils";
import { aiRoutingBaseUrl, type AiProviderRouting } from "@paperclipai/shared";
import { logger } from "../middleware/logger.js";

const TTL_MS = 60_000;
const MAX_BYTES = 1024 * 1024;
const MAX_MODELS = 500;

const cache = new Map<string, { until: number; models: AdapterModel[] }>();
const pending = new Map<string, Promise<AdapterModel[]>>();

class DiscoveryFailure extends Error {
  constructor(readonly code: string) { super(code); }
}

export function resetGatewayModelsCacheForTests() {
  cache.clear();
  pending.clear();
}

function gatewayHeaders(routing: AiProviderRouting, credential: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (!credential || routing.auth === "none") return headers;
  if (routing.auth === "api_key") return { ...headers, "x-api-key": credential, "anthropic-version": "2023-06-01" };
  return { ...headers, Authorization: `Bearer ${credential}` };
}

async function readBody(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new DiscoveryFailure("gateway_models_invalid_response");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw new DiscoveryFailure("gateway_models_invalid_response");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof DiscoveryFailure || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))) throw error;
    throw new DiscoveryFailure("gateway_models_invalid_response");
  } finally {
    reader.releaseLock();
  }
}

function parseModels(body: unknown): AdapterModel[] {
  const data = body && typeof body === "object" ? (body as { data?: unknown }).data : undefined;
  if (!Array.isArray(data)) throw new DiscoveryFailure("gateway_models_invalid_response");
  const models = new Map<string, AdapterModel>();
  for (const entry of data) {
    if (models.size >= MAX_MODELS) break;
    const { id, display_name: displayName } = (entry && typeof entry === "object" ? entry : {}) as { id?: unknown; display_name?: unknown };
    if (typeof id !== "string" || id.length < 1 || id.length > 256 || models.has(id)) continue;
    models.set(id, { id, label: typeof displayName === "string" && displayName.trim() ? displayName : id });
  }
  return [...models.values()];
}

function failureCode(error: unknown): string {
  if (error instanceof DiscoveryFailure) return error.code;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "gateway_models_timeout";
  return "gateway_models_request_failed";
}

/**
 * Custom gateways (e.g. LiteLLM) list their models at `<baseUrl>/models`; failures fall back to manual entry.
 * Set PAPERCLIP_GATEWAY_MODEL_DISCOVERY=off to stop the server from calling gateway URLs.
 */
export async function listGatewayModels(input: {
  connectionId: string;
  routing: AiProviderRouting;
  harness: string;
  credential: string;
  refresh?: boolean;
  request?: typeof fetch;
}): Promise<AdapterModel[]> {
  if (process.env.PAPERCLIP_GATEWAY_MODEL_DISCOVERY?.trim().toLowerCase() === "off") return [];
  const baseUrl = aiRoutingBaseUrl(input.routing, input.harness);
  if (!baseUrl) return [];
  const key = `${input.connectionId}|${baseUrl}|${createHash("sha256").update(input.credential).digest("hex").slice(0, 16)}`;
  const hit = cache.get(key);
  if (!input.refresh && hit && hit.until > Date.now()) return hit.models;
  const inflight = pending.get(key);
  if (inflight) return inflight;
  const request = input.request ?? fetch;
  const promise = (async () => {
    try {
      const response = await request(`${baseUrl}/models`, {
        headers: gatewayHeaders(input.routing, input.credential),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new DiscoveryFailure(`gateway_models_http_${response.status}`);
      }
      const models = parseModels(await readBody(response));
      const now = Date.now();
      for (const [cachedKey, entry] of cache) if (entry.until <= now) cache.delete(cachedKey);
      cache.set(key, { until: now + TTL_MS, models });
      return models;
    } catch (error) {
      // Never log the URL, headers, credential, or provider body.
      logger.warn({ code: failureCode(error) }, "Gateway model discovery failed");
      // A failed refresh keeps the last list instead of wiping the picker.
      return cache.get(key)?.models ?? [];
    }
  })();
  pending.set(key, promise);
  try { return await promise; } finally { pending.delete(key); }
}
