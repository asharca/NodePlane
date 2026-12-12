// Centralized query key factories. Every useQuery / invalidate call should pull
// its key from here so that invalidations always match and stale keys never drift.
export const queryKeys = {
	me: () => ["me"] as const,
	adminUsers: () => ["auth", "admin", "users"] as const,
	authConfig: () => ["auth-config"] as const,
	apiKey: () => ["api-key"] as const,
	settings: () => ["settings"] as const,
	subscriptions: () => ["subscriptions"] as const,
	jobs: (subscriptionId: string) => ["jobs", subscriptionId] as const,
	results: (subscriptionId: string, jobId?: string | null) =>
		jobId
			? (["results", subscriptionId, jobId] as const)
			: (["results", subscriptionId] as const),
	exportLogs: (subscriptionId: string) =>
		["export-logs", subscriptionId] as const,
	platformRules: () => ["platform-rules"] as const,
	testNodes: () => ["test-nodes"] as const,
	notifyChannels: () => ["notify-channels"] as const,
	latestJobs: () => ["latest-jobs"] as const,
	scheduler: () => ["scheduler"] as const,
	schedulerHistory: (subscriptionId: string) =>
		["scheduler-history", subscriptionId] as const,
	nodes: (subscriptionId: string) => ["nodes", subscriptionId] as const,
	gatewayConfig: () => ["gateway", "config"] as const,
	gatewayStatus: () => ["gateway", "status"] as const,
	gatewayProxies: () => ["gateway", "proxies"] as const,
	gatewayProviders: () => ["gateway", "providers"] as const,
	gatewaySyncLogs: () => ["gateway", "sync-logs"] as const,
	gatewayConnections: () => ["gateway", "connections"] as const,
	gatewayDevices: () => ["gateway", "devices"] as const,
	gatewayProxyAccounts: (params: Record<string, string>) =>
		["gateway", "proxy-accounts", params] as const,
	gatewayProxyClientIPs: (params: { Range: string; PublicOnly: boolean }) =>
		["gateway", "proxy-client-ips", params] as const,
	gatewayRelayEntries: () => ["gateway", "relay-entries"] as const,
	gatewayClashTemplates: () => ["gateway", "clash-templates"] as const,
	gatewayShares: () => ["gateway", "shares"] as const,
	gatewayShareLogs: (shareId: string) =>
		["gateway", "share-logs", shareId] as const,
	gatewayAvailableNodes: () => ["gateway", "available-nodes"] as const,
	gatewayRules: () => ["gateway", "rules"] as const,
	gatewayRuleProviders: () => ["gateway", "rule-providers"] as const,
	trafficSummary: (params: Record<string, string>) =>
		["gateway", "traffic", "summary", params] as const,
	trafficTimeseries: (params: Record<string, string>) =>
		["gateway", "traffic", "timeseries", params] as const,
	trafficBreakdown: (params: Record<string, string | number>) =>
		["gateway", "traffic", "breakdown", params] as const,
	trafficLiveActivity: (params: Record<string, string | boolean>) =>
		["gateway", "traffic", "live", params] as const,
	trafficActors: (params: Record<string, string>) =>
		["gateway", "traffic", "actors", params] as const,
	trafficActorDetail: (kind: string, key: string, range: string) =>
		["gateway", "traffic", "actor-detail", kind, key, range] as const,
	portalMe: () => ["gateway", "portal", "me"] as const,
	adminOverseasOverview: () =>
		["gateway", "portal", "admin", "overview"] as const,
};
