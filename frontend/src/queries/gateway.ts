import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "../lib/client";
import type { gateway } from "../lib/client.gen";
import { queryKeys } from "./queryKeys";

export function useGatewayConfig() {
	return useQuery({
		queryKey: queryKeys.gatewayConfig(),
		queryFn: () => client.gateway.GetConfig(),
	});
}

export function useUpdateGatewayConfig() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (p: gateway.UpdateConfigParams) =>
			client.gateway.UpdateConfig(p),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: ["gateway"] });
		},
	});
}

export function useGatewayStatus(pollMs = 5000) {
	return useQuery({
		queryKey: queryKeys.gatewayStatus(),
		queryFn: () => client.gateway.GetStatus(),
		refetchInterval: pollMs,
	});
}

export function useGatewayProxies() {
	return useQuery({
		queryKey: queryKeys.gatewayProxies(),
		queryFn: () => client.gateway.ListProxies(),
	});
}

export function useSelectGatewayProxy() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ group, target }: { group: string; target: string }) =>
			client.gateway.SelectProxy(group, { target }),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayProxies() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayStatus() });
		},
	});
}

export function useTestGatewayProxyDelay() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({
			name,
			test_url = "https://www.gstatic.com/generate_204",
			timeout_ms = 5000,
		}: {
			name: string;
			test_url?: string;
			timeout_ms?: number;
		}) => client.gateway.TestProxyDelay(name, { test_url, timeout_ms }),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayProxies() });
		},
	});
}

export function useGatewayProviders() {
	return useQuery({
		queryKey: queryKeys.gatewayProviders(),
		queryFn: () => client.gateway.ListProviders(),
	});
}

export function useRefreshGatewayProviders() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (providers: string[] = []) =>
			client.gateway.RefreshProviders({ providers }),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayProviders() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayProxies() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewaySyncLogs() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayStatus() });
		},
	});
}

export function useGatewaySyncLogs(limit = 20) {
	return useQuery({
		queryKey: queryKeys.gatewaySyncLogs(),
		queryFn: () => client.gateway.ListSyncLogs({ Limit: limit }),
	});
}

export function useGatewayConnections(enabled = true) {
	return useQuery({
		queryKey: queryKeys.gatewayConnections(),
		queryFn: () => client.gateway.ListConnections(),
		enabled,
		refetchInterval: enabled ? 3000 : false,
	});
}

export function useCloseGatewayConnection() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.gateway.CloseConnection(id),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayConnections() });
		},
	});
}

export function useCloseAllGatewayConnections() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () => client.gateway.CloseAllConnections(),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayConnections() });
		},
	});
}

export function useGatewayRules(enabled = true) {
	return useQuery({
		queryKey: queryKeys.gatewayRules(),
		queryFn: () => client.gateway.ListRules(),
		enabled,
		staleTime: 15_000,
	});
}

export function useToggleGatewayRule() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (params: gateway.SetRuleDisabledParams) =>
			client.gateway.SetRuleDisabled(params),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayRules() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayConnections() });
		},
	});
}

export function useAddGatewayRule() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (params: gateway.AddRuleParams) =>
			client.gateway.AddRule(params),
		onSuccess: (res) => {
			qc.setQueryData(queryKeys.gatewayRules(), res.rules);
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayRules() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayConnections() });
		},
	});
}

export function useSaveGatewayRules() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (params: gateway.SaveRulesParams) =>
			client.gateway.SaveRules(params),
		onSuccess: (res) => {
			qc.setQueryData(queryKeys.gatewayRules(), res.rules);
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayRules() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayConnections() });
		},
	});
}

export function useGatewayRuleProviders(enabled = true) {
	return useQuery({
		queryKey: queryKeys.gatewayRuleProviders(),
		queryFn: () => client.gateway.ListRuleProviders(),
		enabled,
		staleTime: 30_000,
	});
}

export function useRefreshGatewayRuleProviders() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (providers: string[] = []) =>
			client.gateway.RefreshRuleProviders({ providers }),
		onSuccess: () => {
			void qc.invalidateQueries({
				queryKey: queryKeys.gatewayRuleProviders(),
			});
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayRules() });
		},
	});
}

export function useTrafficSummary(params: gateway.TrafficRangeParams) {
	return useQuery({
		queryKey: queryKeys.trafficSummary({ ...params }),
		queryFn: () => client.gateway.GetTrafficSummary(params),
		refetchInterval: 15_000,
	});
}

export function useTrafficTimeseries(params: gateway.TrafficRangeParams) {
	return useQuery({
		queryKey: queryKeys.trafficTimeseries({ ...params }),
		queryFn: () => client.gateway.GetTrafficTimeseries(params),
		refetchInterval: 15_000,
	});
}

export function useTrafficBreakdown(
	params: gateway.TrafficBreakdownParams,
	enabled = true,
) {
	return useQuery({
		queryKey: queryKeys.trafficBreakdown({ ...params }),
		queryFn: () => client.gateway.GetTrafficBreakdown(params),
		enabled,
		refetchInterval: enabled ? 15_000 : false,
	});
}

export function useTrafficLiveActivity(
	params: gateway.LiveActivityParams,
	enabled = true,
) {
	return useQuery({
		queryKey: queryKeys.trafficLiveActivity({ ...params }),
		queryFn: () => client.gateway.GetLiveActivity(params),
		enabled,
		refetchInterval: enabled ? 4_000 : false,
	});
}

export function useTrafficActors(params: gateway.ListTrafficActorsParams) {
	return useQuery({
		queryKey: queryKeys.trafficActors({ ...params }),
		queryFn: () => client.gateway.ListTrafficActors(params),
		refetchInterval: 15_000,
	});
}

export function useTrafficActorDetail(
	kind: string,
	key: string,
	range: string,
	enabled = true,
) {
	return useQuery({
		queryKey: queryKeys.trafficActorDetail(kind, key, range),
		queryFn: () =>
			client.gateway.GetTrafficActorDetail(kind, key, { Range: range }),
		enabled: enabled && Boolean(kind && key),
		refetchInterval: enabled && Boolean(kind && key) ? 10_000 : false,
	});
}

export function useClearTraffic() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () => client.gateway.ClearTraffic(),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: ["gateway", "traffic"] });
		},
	});
}

export function useGatewayDevices(enabled = true) {
	return useQuery({
		queryKey: queryKeys.gatewayDevices(),
		queryFn: () => client.gateway.ListDevices(),
		enabled,
		staleTime: 60_000,
	});
}

export function useUpsertDeviceAlias() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({
			ip,
			custom_name,
			site,
		}: {
			ip: string;
			custom_name: string;
			site: string;
		}) => client.gateway.UpsertDeviceAlias(ip, { custom_name, site }),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayDevices() });
			void qc.invalidateQueries({ queryKey: ["gateway", "traffic"] });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayConnections() });
		},
	});
}

export function useSyncDHCPDevices() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () => client.gateway.SyncDHCPDevices(),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayDevices() });
			void qc.invalidateQueries({ queryKey: ["gateway", "traffic"] });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayConnections() });
		},
	});
}

export function useGatewayProxyAccounts(
	params: gateway.ProxyAccountsParams,
	enabled = true,
) {
	return useQuery({
		queryKey: queryKeys.gatewayProxyAccounts({ ...params }),
		queryFn: () => client.gateway.ListProxyAccounts(params),
		enabled,
		refetchInterval: enabled ? 15_000 : false,
	});
}

export function useGatewayProxyClientIPs(
	params: gateway.ProxyClientIPsParams,
	enabled = true,
) {
	return useQuery({
		queryKey: queryKeys.gatewayProxyClientIPs({
			Range: params.Range,
			PublicOnly: params.PublicOnly,
		}),
		queryFn: () => client.gateway.ListProxyClientIPs(params),
		enabled,
		refetchInterval: enabled ? 15_000 : false,
	});
}

export function useGatewayRelayEntries(enabled = true) {
	return useQuery({
		queryKey: queryKeys.gatewayRelayEntries(),
		queryFn: () => client.gateway.ListRelayEntries(),
		enabled,
	});
}

export function useCreateRelayEntry() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (params: gateway.CreateRelayEntryParams) =>
			client.gateway.CreateRelayEntry(params),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayRelayEntries() });
		},
	});
}

export function useUpdateRelayEntry() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({
			id,
			params,
		}: {
			id: string;
			params: gateway.UpdateRelayEntryParams;
		}) => client.gateway.UpdateRelayEntry(id, params),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayRelayEntries() });
		},
	});
}

export function useDeleteRelayEntry() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.gateway.DeleteRelayEntry(id),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayRelayEntries() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayShares() });
		},
	});
}

export function useGatewayShares(enabled = true) {
	return useQuery({
		queryKey: queryKeys.gatewayShares(),
		queryFn: () => client.gateway.ListUserShares(),
		enabled,
	});
}

export function useCreateUserShare() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (params: gateway.CreateUserShareParams) =>
			client.gateway.CreateUserShare(params),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayShares() });
		},
	});
}

export function useUpdateUserShare() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({
			id,
			params,
		}: {
			id: string;
			params: gateway.UpdateUserShareParams;
		}) => client.gateway.UpdateUserShare(id, params),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayShares() });
		},
	});
}

export function useRotateUserShareToken() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.gateway.RotateUserShareToken(id),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayShares() });
		},
	});
}

export function useDeleteUserShare() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.gateway.DeleteUserShare(id),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayShares() });
		},
	});
}

export function useUserShareLogs(shareId: string | null, enabled = true) {
	return useQuery({
		queryKey: queryKeys.gatewayShareLogs(shareId ?? ""),
		queryFn: () => client.gateway.ListUserShareLogs(shareId ?? ""),
		enabled: Boolean(shareId) && enabled,
	});
}

export function useSyncCelerityUsers() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () => client.gateway.SyncCelerityUsers(),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayRelayEntries() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayShares() });
		},
	});
}

export function useGatewayAvailableNodes(enabled = true) {
	return useQuery({
		queryKey: queryKeys.gatewayAvailableNodes(),
		queryFn: () => client.gateway.ListAvailableNodes(),
		enabled,
		staleTime: 60_000,
	});
}

// ---------------------------------------------------------------------------
// Overseas Portal & Admin Approval Hooks
// ---------------------------------------------------------------------------

export function usePortalMe(enabled = true) {
	return useQuery({
		queryKey: queryKeys.portalMe(),
		queryFn: () => client.gateway.GetPortalMe(),
		enabled,
		refetchInterval: enabled ? 10_000 : false,
	});
}

export function useApplyOverseasAccess() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (p: gateway.ApplyOverseasParams) =>
			client.gateway.ApplyOverseasAccess(p),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
			void qc.invalidateQueries({ queryKey: queryKeys.adminOverseasOverview() });
		},
	});
}

export function useToggleOverseasAccess() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (p: gateway.ToggleOverseasParams) =>
			client.gateway.ToggleOverseasAccess(p),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
			void qc.invalidateQueries({ queryKey: queryKeys.adminOverseasOverview() });
		},
	});
}

export function useCancelOverseasRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.gateway.CancelOverseasRequest(id),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
			void qc.invalidateQueries({ queryKey: queryKeys.adminOverseasOverview() });
		},
	});
}

export function useAdminOverseasOverview(enabled = true) {
	return useQuery({
		queryKey: queryKeys.adminOverseasOverview(),
		queryFn: () => client.gateway.AdminListOverseasOverview(),
		enabled,
		refetchInterval: enabled ? 15_000 : false,
	});
}

export function useAdminReviewOverseasRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({
			id,
			params,
		}: {
			id: string;
			params: gateway.AdminReviewRequestParams;
		}) => client.gateway.AdminReviewOverseasRequest(id, params),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.adminOverseasOverview() });
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayDevices() });
		},
	});
}

export function useAdminUpsertOverseasGrant() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (params: gateway.AdminUpsertGrantParams) =>
			client.gateway.AdminUpsertOverseasGrant(params),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.adminOverseasOverview() });
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
		},
	});
}

export function useAdminRevokeOverseasGrant() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.gateway.AdminRevokeOverseasGrant(id),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.adminOverseasOverview() });
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
		},
	});
}

export function useAdminSyncOverseasROS() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () => client.gateway.AdminSyncOverseasROS(),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.adminOverseasOverview() });
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
		},
	});
}
