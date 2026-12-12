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
		mutationFn: ({
			group,
			target,
			closeConnections = true,
		}: {
			group: string;
			target: string;
			closeConnections?: boolean;
		}) =>
			client.gateway.SelectProxy(group, {
				target,
				close_connections: closeConnections,
			}),
		onMutate: async ({ group, target }) => {
			await qc.cancelQueries({ queryKey: queryKeys.gatewayProxies() });
			const prev = qc.getQueryData<gateway.ProxiesResponse>(
				queryKeys.gatewayProxies(),
			);
			if (prev) {
				qc.setQueryData<gateway.ProxiesResponse>(queryKeys.gatewayProxies(), {
					...prev,
					groups: prev.groups.map((g) =>
						g.name === group ? { ...g, now: target } : g,
					),
				});
			}
			return { prev };
		},
		onError: (_err, _vars, ctx) => {
			if (ctx?.prev) {
				qc.setQueryData(queryKeys.gatewayProxies(), ctx.prev);
			}
		},
		onSettled: () => {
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
		onMutate: async (id) => {
			await qc.cancelQueries({ queryKey: queryKeys.gatewayConnections() });
			const prev = qc.getQueryData<gateway.ConnectionsResponse>(
				queryKeys.gatewayConnections(),
			);
			if (prev) {
				qc.setQueryData<gateway.ConnectionsResponse>(
					queryKeys.gatewayConnections(),
					{
						...prev,
						connections: prev.connections.filter((c) => c.id !== id),
					},
				);
			}
			return { prev };
		},
		onError: (_err, _id, ctx) => {
			if (ctx?.prev) {
				qc.setQueryData(queryKeys.gatewayConnections(), ctx.prev);
			}
		},
		onSettled: () => {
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
		onMutate: async (params) => {
			await qc.cancelQueries({ queryKey: queryKeys.gatewayRules() });
			const prev = qc.getQueryData<gateway.RulesResponse>(
				queryKeys.gatewayRules(),
			);
			if (prev) {
				qc.setQueryData<gateway.RulesResponse>(queryKeys.gatewayRules(), {
					...prev,
					rules: prev.rules.map((r) =>
						r.index === params.index ? { ...r, disabled: params.disabled } : r,
					),
				});
			}
			return { prev };
		},
		onError: (_err, _params, ctx) => {
			if (ctx?.prev) {
				qc.setQueryData(queryKeys.gatewayRules(), ctx.prev);
			}
		},
		onSettled: () => {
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
		onMutate: async ({ ip, custom_name, site }) => {
			await qc.cancelQueries({ queryKey: queryKeys.gatewayDevices() });
			const prev = qc.getQueryData<gateway.DevicesResponse>(
				queryKeys.gatewayDevices(),
			);
			if (prev) {
				const exists = prev.devices.some((d) => d.ip === ip);
				const devices = exists
					? prev.devices.map((d) =>
							d.ip === ip
								? {
										...d,
										custom_name,
										display_name:
											custom_name || d.router_comment || d.dhcp_hostname || ip,
										site: site || d.site,
									}
								: d,
						)
					: [
							...prev.devices,
							{
								ip,
								custom_name,
								owner_user_id: "",
								owner_display_name: "",
								dhcp_hostname: "",
								router_comment: "",
								display_name: custom_name || ip,
								site,
								mac_address: "",
								last_seen: new Date().toISOString(),
								updated_at: new Date().toISOString(),
							},
						];
				qc.setQueryData<gateway.DevicesResponse>(queryKeys.gatewayDevices(), {
					...prev,
					devices,
				});
			}
			return { prev };
		},
		onError: (_err, _vars, ctx) => {
			if (ctx?.prev) qc.setQueryData(queryKeys.gatewayDevices(), ctx.prev);
		},
		onSettled: () => {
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
		onMutate: async (id) => {
			await qc.cancelQueries({ queryKey: queryKeys.gatewayRelayEntries() });
			const prev = qc.getQueryData<gateway.RelayEntriesResponse>(
				queryKeys.gatewayRelayEntries(),
			);
			if (prev) {
				qc.setQueryData<gateway.RelayEntriesResponse>(
					queryKeys.gatewayRelayEntries(),
					{
						...prev,
						entries: prev.entries.filter((e) => e.id !== id),
					},
				);
			}
			return { prev };
		},
		onError: (_err, _id, ctx) => {
			if (ctx?.prev) {
				qc.setQueryData(queryKeys.gatewayRelayEntries(), ctx.prev);
			}
		},
		onSettled: () => {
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
			void qc.invalidateQueries({
				queryKey: queryKeys.gatewayClashTemplates(),
			});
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
			void qc.invalidateQueries({
				queryKey: queryKeys.gatewayClashTemplates(),
			});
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
		onMutate: async (id) => {
			await qc.cancelQueries({ queryKey: queryKeys.gatewayShares() });
			const prev = qc.getQueryData<gateway.UserSharesResponse>(
				queryKeys.gatewayShares(),
			);
			if (prev) {
				qc.setQueryData<gateway.UserSharesResponse>(queryKeys.gatewayShares(), {
					...prev,
					shares: prev.shares.filter((s) => s.id !== id),
				});
			}
			return { prev };
		},
		onError: (_err, _id, ctx) => {
			if (ctx?.prev) qc.setQueryData(queryKeys.gatewayShares(), ctx.prev);
		},
		onSettled: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayShares() });
			void qc.invalidateQueries({
				queryKey: queryKeys.gatewayClashTemplates(),
			});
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

export function useGatewayClashTemplates(enabled = true) {
	return useQuery({
		queryKey: queryKeys.gatewayClashTemplates(),
		queryFn: () => client.gateway.ListClashTemplates(),
		enabled,
	});
}

export function useCreateClashTemplate() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (params: gateway.CreateClashTemplateParams) =>
			client.gateway.CreateClashTemplate(params),
		onSuccess: () => {
			void qc.invalidateQueries({
				queryKey: queryKeys.gatewayClashTemplates(),
			});
		},
	});
}

export function useUpdateClashTemplate() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({
			id,
			params,
		}: {
			id: string;
			params: gateway.UpdateClashTemplateParams;
		}) => client.gateway.UpdateClashTemplate(id, params),
		onSuccess: () => {
			void qc.invalidateQueries({
				queryKey: queryKeys.gatewayClashTemplates(),
			});
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayShares() });
		},
	});
}

export function useDeleteClashTemplate() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.gateway.DeleteClashTemplate(id),
		onSuccess: () => {
			void qc.invalidateQueries({
				queryKey: queryKeys.gatewayClashTemplates(),
			});
		},
	});
}

export function usePreviewClashTemplate() {
	return useMutation({
		mutationFn: (params: gateway.PreviewClashTemplateParams) =>
			client.gateway.PreviewClashTemplate(params),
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
			void qc.invalidateQueries({
				queryKey: queryKeys.adminOverseasOverview(),
			});
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayDevices() });
		},
	});
}

export function useToggleOverseasAccess() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (p: gateway.ToggleOverseasParams) =>
			client.gateway.ToggleOverseasAccess(p),
		onMutate: async (p) => {
			await Promise.all([
				qc.cancelQueries({ queryKey: queryKeys.portalMe() }),
				qc.cancelQueries({ queryKey: queryKeys.adminOverseasOverview() }),
			]);
			const prevPortal = qc.getQueryData<gateway.PortalMeResponse>(
				queryKeys.portalMe(),
			);
			const prevAdmin = qc.getQueryData<gateway.AdminOverseasOverviewResponse>(
				queryKeys.adminOverseasOverview(),
			);

			const patchGrant = (
				g: gateway.OverseaAccessGrant,
			): gateway.OverseaAccessGrant => {
				if (g.device_ip !== p.device_ip) return g;
				return p.scope === "zunyi_server"
					? { ...g, zunyi_server_enabled: p.enabled }
					: { ...g, enabled: p.enabled };
			};

			if (prevPortal) {
				qc.setQueryData<gateway.PortalMeResponse>(queryKeys.portalMe(), {
					...prevPortal,
					current_grant: prevPortal.current_grant
						? patchGrant(prevPortal.current_grant)
						: prevPortal.current_grant,
					my_grants: Array.isArray(prevPortal.my_grants)
						? prevPortal.my_grants.map(patchGrant)
						: prevPortal.my_grants,
				});
			}

			if (prevAdmin) {
				const nextGrants = Array.isArray(prevAdmin.grants)
					? prevAdmin.grants.map(patchGrant)
					: prevAdmin.grants;
				qc.setQueryData<gateway.AdminOverseasOverviewResponse>(
					queryKeys.adminOverseasOverview(),
					{
						...prevAdmin,
						grants: nextGrants,
					},
				);
			}

			return { prevPortal, prevAdmin };
		},
		onError: (_err, _p, ctx) => {
			if (ctx?.prevPortal) {
				qc.setQueryData(queryKeys.portalMe(), ctx.prevPortal);
			}
			if (ctx?.prevAdmin) {
				qc.setQueryData(queryKeys.adminOverseasOverview(), ctx.prevAdmin);
			}
		},
		onSettled: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
			void qc.invalidateQueries({
				queryKey: queryKeys.adminOverseasOverview(),
			});
		},
	});
}

export function useCancelOverseasRequest() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.gateway.CancelOverseasRequest(id),
		onMutate: async (id) => {
			await qc.cancelQueries({ queryKey: queryKeys.portalMe() });
			const prevPortal = qc.getQueryData<gateway.PortalMeResponse>(
				queryKeys.portalMe(),
			);
			if (prevPortal) {
				qc.setQueryData<gateway.PortalMeResponse>(queryKeys.portalMe(), {
					...prevPortal,
					pending_request:
						prevPortal.pending_request?.id === id
							? (null as unknown as gateway.OverseaAccessRequest)
							: prevPortal.pending_request,
					my_requests: Array.isArray(prevPortal.my_requests)
						? prevPortal.my_requests.map((r) =>
								r.id === id ? { ...r, status: "cancelled" } : r,
							)
						: prevPortal.my_requests,
				});
			}
			return { prevPortal };
		},
		onError: (_err, _id, ctx) => {
			if (ctx?.prevPortal) {
				qc.setQueryData(queryKeys.portalMe(), ctx.prevPortal);
			}
		},
		onSettled: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
			void qc.invalidateQueries({
				queryKey: queryKeys.adminOverseasOverview(),
			});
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
		onMutate: async ({ id, params }) => {
			await qc.cancelQueries({ queryKey: queryKeys.adminOverseasOverview() });
			const prev = qc.getQueryData<gateway.AdminOverseasOverviewResponse>(
				queryKeys.adminOverseasOverview(),
			);
			if (prev) {
				const target = (prev.pending_requests ?? []).find((r) => r.id === id);
				const nextPending = (prev.pending_requests ?? []).filter(
					(r) => r.id !== id,
				);
				const nextRecent = target
					? [
							{
								...target,
								status: params.approve ? "approved" : "rejected",
								review_note: params.note,
								updated_at: new Date().toISOString(),
							},
							...(prev.recent_requests ?? []),
						]
					: prev.recent_requests;
				qc.setQueryData<gateway.AdminOverseasOverviewResponse>(
					queryKeys.adminOverseasOverview(),
					{
						...prev,
						stats: prev.stats
							? {
									...prev.stats,
									pending_count: Math.max(0, prev.stats.pending_count - 1),
								}
							: prev.stats,
						pending_requests: nextPending,
						recent_requests: nextRecent,
					},
				);
			}
			return { prev };
		},
		onError: (_err, _vars, ctx) => {
			if (ctx?.prev) {
				qc.setQueryData(queryKeys.adminOverseasOverview(), ctx.prev);
			}
		},
		onSettled: () => {
			void qc.invalidateQueries({
				queryKey: queryKeys.adminOverseasOverview(),
			});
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
			void qc.invalidateQueries({
				queryKey: queryKeys.adminOverseasOverview(),
			});
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
			void qc.invalidateQueries({ queryKey: queryKeys.gatewayDevices() });
		},
	});
}

export function useAdminRevokeOverseasGrant() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.gateway.AdminRevokeOverseasGrant(id),
		onMutate: async (id) => {
			await qc.cancelQueries({ queryKey: queryKeys.adminOverseasOverview() });
			const prev = qc.getQueryData<gateway.AdminOverseasOverviewResponse>(
				queryKeys.adminOverseasOverview(),
			);
			if (prev) {
				qc.setQueryData<gateway.AdminOverseasOverviewResponse>(
					queryKeys.adminOverseasOverview(),
					{
						...prev,
						grants: (prev.grants ?? []).map((g) =>
							g.id === id
								? {
										...g,
										revoked: true,
										enabled: false,
										zunyi_server_enabled: false,
									}
								: g,
						),
					},
				);
			}
			return { prev };
		},
		onError: (_err, _id, ctx) => {
			if (ctx?.prev) {
				qc.setQueryData(queryKeys.adminOverseasOverview(), ctx.prev);
			}
		},
		onSettled: () => {
			void qc.invalidateQueries({
				queryKey: queryKeys.adminOverseasOverview(),
			});
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
		},
	});
}

export function useAdminSyncOverseasROS() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () => client.gateway.AdminSyncOverseasROS(),
		onSuccess: () => {
			void qc.invalidateQueries({
				queryKey: queryKeys.adminOverseasOverview(),
			});
			void qc.invalidateQueries({ queryKey: queryKeys.portalMe() });
		},
	});
}
