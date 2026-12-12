// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AiConnectionBinding, AiManagedConnectionSummary } from "@paperclipai/shared";
import { aiConnectionsApi } from "@/api/ai-connections";
import { agentsApi } from "@/api/agents";
import { useConnectionModels } from "./useConnectionModels";

vi.mock("@/api/ai-connections", () => ({ aiConnectionsApi: { list: vi.fn() } }));
vi.mock("@/api/agents", () => ({ agentsApi: { adapterModels: vi.fn() } }));

const binding: AiConnectionBinding = { provider: "openrouter", method: "api_key", mode: "shared", connectionId: "router", grantId: "grant" };
const account: AiManagedConnectionSummary = {
  id: "router", grantId: "grant", companyId: "company", provider: "openrouter", method: "api_key",
  name: "Company OpenRouter", ownership: "shared", isDefault: false, status: "connected",
  routing: { kind: "openrouter", protocol: "chat", auth: "bearer", models: [] },
};
const catalog = [
  { id: "openrouter/z-ai/glm-5", label: "Z.AI GLM" },
  { id: "openrouter/anthropic/claude-sonnet-4.5", label: "Claude Sonnet" },
  { id: "openrouter/openrouter/auto", label: "Auto Router" },
];
let root: Root;
let client: QueryClient;
let result: ReturnType<typeof useConnectionModels>;
let render: (value: AiConnectionBinding | undefined) => Promise<void>;

beforeEach(() => {
  vi.mocked(agentsApi.adapterModels).mockResolvedValue(catalog);
  vi.mocked(aiConnectionsApi.list).mockResolvedValue({ currentUserId: "you", connections: [account], canManageConnections: true });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  client?.clear();
  vi.resetAllMocks();
});

async function mount(accounts: AiManagedConnectionSummary[] = [account], harness = "opencode_local", value: AiConnectionBinding | undefined = binding) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["ai-connections", "company"], { currentUserId: "you", connections: accounts });
  root = createRoot(document.createElement("div"));
  function Probe({ value }: { value: AiConnectionBinding | undefined }) {
    result = useConnectionModels("company", value, harness);
    return null;
  }
  render = async next => { await act(async () => root.render(<QueryClientProvider client={client}><Probe value={next} /></QueryClientProvider>)); };
  await render(value);
}

it.each(["opencode_local", "pi_local", "codex_local", "claude_local", "hermes_local"])("automatically discovers an empty OpenRouter connection's models for %s", async harness => {
  await mount([account], harness);
  await vi.waitFor(() => expect(result?.models).toHaveLength(3));
  expect(agentsApi.adapterModels).toHaveBeenCalledWith("company", "opencode_local", { provider: "openrouter" });
  expect(result?.models.map(m => m.id)).toEqual(catalog.map(m => ["opencode_local", "pi_local"].includes(harness) ? m.id : m.id.slice("openrouter/".length)));
  expect(result?.models.map(m => m.label)).toEqual(catalog.map(m => m.label));
  expect(result?.resolveModel("anthropic/custom-model")).toBe(["opencode_local", "pi_local"].includes(harness) ? "openrouter/anthropic/custom-model" : "anthropic/custom-model");
});

it("also discovers models for legacy OpenRouter connections without routing metadata", async () => {
  await mount([{ ...account, routing: undefined }]);
  await vi.waitFor(() => expect(result?.models).toEqual(catalog));
});

it("preserves an explicit connection model list instead of replacing it with the public catalog", async () => {
  await mount([{ ...account, routing: { ...account.routing!, models: [{ id: "company/model", label: "Approved model" }] } }]);
  expect(result?.models).toEqual([{ id: "openrouter/company/model", label: "Approved model" }]);
  expect(agentsApi.adapterModels).not.toHaveBeenCalled();
});

const gateway: AiManagedConnectionSummary = { ...account, id: "gateway", grantId: "gateway-grant", provider: "openai", routing: { kind: "gateway", protocol: "chat", auth: "bearer", baseUrl: "https://example.com/v1", models: [] } };
const gatewayBinding: AiConnectionBinding = { provider: "openai", method: "api_key", mode: "shared", connectionId: gateway.id, grantId: gateway.grantId };

it("does not reuse public OpenRouter models after switching to a custom gateway", async () => {
  await mount([account, gateway]);
  await vi.waitFor(() => expect(result?.models).toEqual(catalog));
  vi.mocked(agentsApi.adapterModels).mockResolvedValue([]);
  await render(gatewayBinding);
  await vi.waitFor(() => expect(agentsApi.adapterModels).toHaveBeenCalledWith("company", "opencode_local", { provider: "gateway", aiConnection: gatewayBinding, agentId: undefined }));
  expect(result?.models).toEqual([]);
  expect(result?.resolveModel("private-model")).toBe("paperclip/private-model");
});

it("discovers custom gateway models through the server and merges them with the manual list", async () => {
  const manual: AiManagedConnectionSummary = { ...gateway, routing: { ...gateway.routing!, models: [{ id: "crv-tu-dong", label: "Manual auto" }] } };
  vi.mocked(agentsApi.adapterModels).mockResolvedValue([{ id: "gpt-6.2-sol", label: "gpt-6.2-sol" }, { id: "crv-tu-dong", label: "crv-tu-dong" }]);
  await mount([manual], "codex_local", gatewayBinding);
  await vi.waitFor(() => expect(result?.models.map(m => m.id)).toEqual(["crv-tu-dong", "gpt-6.2-sol"]));
  expect(result?.models[0]?.label).toBe("Manual auto");
  expect(agentsApi.adapterModels).toHaveBeenCalledWith("company", "codex_local", { provider: "gateway", aiConnection: gatewayBinding, agentId: undefined });
  expect(result?.allowCustom).toBe(true);
  expect(result?.error).toBeNull();

  vi.mocked(agentsApi.adapterModels).mockResolvedValue([{ id: "claude-sonnet-5", label: "Claude Sonnet 5" }]);
  expect(result?.refreshModels).toBeDefined();
  await act(async () => { await result?.refreshModels?.(); });
  expect(agentsApi.adapterModels).toHaveBeenLastCalledWith("company", "codex_local", { provider: "gateway", aiConnection: gatewayBinding, agentId: undefined, refresh: true });
  await vi.waitFor(() => expect(result?.models.map(m => m.id)).toEqual(["crv-tu-dong", "claude-sonnet-5"]));
});

it("passes the agent id and falls back silently to the manual list when gateway discovery fails", async () => {
  const manual: AiManagedConnectionSummary = { ...gateway, routing: { ...gateway.routing!, kind: "local", models: [{ id: "local-model" }] } };
  vi.mocked(agentsApi.adapterModels).mockRejectedValue(new Error("Gateway unavailable"));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["ai-connections", "company"], { currentUserId: "you", connections: [manual] });
  root = createRoot(document.createElement("div"));
  function Probe() {
    result = useConnectionModels("company", gatewayBinding, "codex_local", "agent-1");
    return null;
  }
  await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
  await vi.waitFor(() => expect(agentsApi.adapterModels).toHaveBeenCalledWith("company", "codex_local", { provider: "gateway", aiConnection: gatewayBinding, agentId: "agent-1" }));
  await vi.waitFor(() => expect(result?.isLoading).toBe(false));
  expect(result?.models).toEqual([{ id: "local-model", label: "local-model" }]);
  expect(result?.error).toBeNull();
  expect(result?.allowCustom).toBe(true);
  await act(async () => { await result?.refreshModels?.(); });
  expect(result?.models).toEqual([{ id: "local-model", label: "local-model" }]);
});

it("does not run gateway discovery for Bedrock or curated OpenRouter connections", async () => {
  const bedrock: AiManagedConnectionSummary = { ...gateway, routing: { ...gateway.routing!, protocol: "bedrock", models: [{ id: "anthropic.claude" }] } };
  await mount([bedrock], "claude_local", gatewayBinding);
  expect(result?.models.map(m => m.label)).toEqual(["anthropic.claude"]);
  expect(result?.refreshModels).toBeUndefined();
  expect(result?.allowCustom).toBe(false);
  expect(agentsApi.adapterModels).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  await mount([{ ...account, routing: { ...account.routing!, models: [{ id: "company/model" }] } }]);
  expect(result?.allowCustom).toBe(false);
  expect(agentsApi.adapterModels).not.toHaveBeenCalled();
});

it("leaves native model discovery alone", async () => {
  await mount([], "codex_local", { provider: "openai", method: "subscription", mode: "responsible_user" });
  expect(result).toBeUndefined();
  expect(agentsApi.adapterModels).not.toHaveBeenCalled();
});

it("only uses the current person's default connection models", async () => {
  await mount([
    { ...account, ownership: "personal", ownerUserId: "someone-else", isDefault: true, routing: { ...account.routing!, models: [{ id: "other/private-model" }] } },
    { ...account, ownership: "personal", ownerUserId: "you", isDefault: true },
  ], "opencode_local", { provider: "openrouter", method: "api_key", mode: "responsible_user" });
  await vi.waitFor(() => expect(result?.models).toEqual(catalog));
});

it("exposes loading and allows retry after a catalog failure", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(agentsApi.adapterModels).mockReturnValueOnce(new Promise((_, rejectPromise) => { reject = rejectPromise; }));
  await mount();
  expect(result?.isLoading).toBe(true);
  await act(async () => reject(new Error("Catalog unavailable")));
  await vi.waitFor(() => expect(result?.error?.message).toBe("Catalog unavailable"));
  expect(result?.isLoading).toBe(false);
  expect(result?.resolveModel("manual/model")).toBe("openrouter/manual/model");
  await act(async () => { await result?.refreshModels?.(); });
  await vi.waitFor(() => expect(result?.models).toEqual(catalog));
  expect(result?.error).toBeNull();
});
