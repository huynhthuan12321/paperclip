import { useQuery, useQueryClient } from "@tanstack/react-query";
import { aiRoutingModel, type AiConnectionBinding, type AiProviderRouting } from "@paperclipai/shared";
import { aiConnectionsApi } from "@/api/ai-connections";
import { agentsApi } from "@/api/agents";
import { useQueryView } from "@/components/QueryView";
import { queryKeys } from "@/lib/queryKeys";

export function useConnectionModelsState(
  companyId: string | null | undefined,
  binding: AiConnectionBinding | undefined,
  harness: string,
  agentId?: string,
) {
  const queryClient = useQueryClient();
  const accounts = useQuery({
    queryKey: ["ai-connections", companyId],
    queryFn: () => aiConnectionsApi.list(companyId!),
    enabled: Boolean(companyId && binding),
  });
  const connection = accounts.data?.connections.find((c) =>
    binding?.mode === "responsible_user"
      ? c.provider === binding.provider && c.isDefault && c.ownerUserId === accounts.data?.currentUserId && c.ownership === "personal"
      : c.id === binding?.connectionId && c.grantId === binding?.grantId,
  );
  const routing = connection?.routing;
  const openRouter = routing?.kind === "openrouter" || (!routing && binding?.provider === "openrouter");
  const discover = openRouter && !routing?.models.length;
  // Reuse the existing public catalog and its query cache. It returns OpenCode IDs;
  // strip only that transport prefix for other harnesses (openrouter/auto is
  // itself a valid upstream model ID).
  const catalog = useQuery({
    queryKey: queryKeys.agents.adapterModels(companyId ?? "none", "opencode_local", null, "openrouter"),
    queryFn: () => agentsApi.adapterModels(companyId!, "opencode_local", { provider: "openrouter" }),
    enabled: Boolean(companyId && discover),
    staleTime: 60_000,
  });
  const catalogView = useQueryView(catalog);
  // Custom gateways (e.g. LiteLLM) list their models through the server. Any
  // failure falls back silently to the manual list plus custom entry.
  const gateway = (routing?.kind === "gateway" || routing?.kind === "local") && routing.protocol !== "bedrock";
  const gatewayKey = [...queryKeys.agents.adapterModels(companyId ?? "none", harness, null, "gateway"), connection?.id, connection?.grantId];
  const gatewayFetch = (refresh?: boolean) =>
    agentsApi.adapterModels(companyId!, harness, { provider: "gateway", aiConnection: binding, agentId, ...(refresh ? { refresh } : {}) });
  const gatewayModels = useQuery({
    queryKey: gatewayKey,
    queryFn: () => gatewayFetch(),
    enabled: Boolean(companyId && binding && connection && gateway),
    staleTime: 60_000,
    retry: false,
  });
  const effectiveRouting: AiProviderRouting | undefined = routing ?? (openRouter
    ? { kind: "openrouter", protocol: "chat", auth: "bearer", models: [] }
    : undefined);
  const modelOptions = discover
    ? (catalog.data ?? []).map((m) => ({ ...m, id: ["opencode_local", "pi_local"].includes(harness) ? m.id : m.id.replace(/^openrouter\//, "") }))
    : gateway
      ? [...(routing?.models ?? []), ...(gatewayModels.data ?? [])].filter((m, i, all) => all.findIndex((other) => other.id === m.id) === i)
      : routing?.models ?? [];
  const connectionModels = effectiveRouting
    ? {
        models: modelOptions.map((m) => ({
          id: aiRoutingModel(effectiveRouting, harness, m.id),
          label: m.label ?? m.id,
        })),
        isLoading: discover ? catalog.isLoading || catalogView.kind === "reconnecting" : gateway && gatewayModels.isLoading,
        error: discover && catalogView.kind === "error" ? catalog.error : null,
        refreshing: discover ? catalog.isFetching : gateway && gatewayModels.isFetching,
        refreshModels: discover
          ? async () => { await catalog.refetch(); }
          : gateway
            ? async () => {
                try {
                  await queryClient.fetchQuery({ queryKey: gatewayKey, queryFn: () => gatewayFetch(true), staleTime: 0, retry: false });
                } catch {
                  // Keep the manual list and custom entry available.
                }
              }
            : undefined,
        allowCustom: modelOptions.length === 0 || gateway,
        resolveModel: (model: string) =>
          aiRoutingModel(effectiveRouting, harness, model),
      }
    : undefined;
  return {
    connectionModels,
    loading: accounts.isLoading,
    refreshing: accounts.isFetching,
    error: accounts.error,
    refresh: async () => { await accounts.refetch(); },
  };
}

export function useConnectionModels(
  companyId: string | null | undefined,
  binding: AiConnectionBinding | undefined,
  harness: string,
  agentId?: string,
) {
  return useConnectionModelsState(companyId, binding, harness, agentId).connectionModels;
}
