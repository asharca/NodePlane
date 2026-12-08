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
		staleTime: 60_000,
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

export function useTrafficBreakdown(params: gateway.TrafficBreakdownParams) {
	return useQuery({
		queryKey: queryKeys.trafficBreakdown({ ...params }),
		queryFn: () => client.gateway.GetTrafficBreakdown(params),
		refetchInterval: 15_000,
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
