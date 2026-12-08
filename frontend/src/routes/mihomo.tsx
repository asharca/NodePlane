import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
	Activity,
	AlertTriangle,
	ArrowDown,
	ArrowUp,
	CheckCircle2,
	Database,
	Gauge,
	Lock,
	Pencil,
	RefreshCw,
	Route as RouteIcon,
	Server,
	Settings2,
	ShieldAlert,
	ShieldCheck,
	Trash2,
	X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/asharca/card";
import { CopyButton } from "@/components/asharca/copy-button";
import { EmptyState } from "@/components/asharca/empty-state";
import { IconButton } from "@/components/asharca/icon-button";
import { Page, PageHeader } from "@/components/asharca/page";
import { Panel } from "@/components/asharca/panel";
import { SearchInput } from "@/components/asharca/search-input";
import { StatusBadge } from "@/components/asharca/status-badge";
import { Toolbar } from "@/components/asharca/toolbar";
import { Sparkline } from "@/components/charts/sparkline";
import {
	DeviceAliasDrawer,
	type DeviceAliasTarget,
} from "@/components/gateway/device-alias-drawer";
import { RulesWorkbench } from "@/components/gateway/rules-workbench";
import {
	Alert,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { NumberTicker } from "@/components/motion/number-ticker";
import { Table, type TableColumn } from "@/components/motion/table";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@/components/motion/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip } from "@/components/ui/tooltip";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { formatBytes, formatRateBps, formatSpeed } from "@/lib/format";
import {
	useAPIKey,
	useCloseAllGatewayConnections,
	useCloseGatewayConnection,
	useGatewayConfig,
	useGatewayConnections,
	useGatewayDevices,
	useGatewayProviders,
	useGatewayProxies,
	useGatewayRuleProviders,
	useGatewayRules,
	useGatewayStatus,
	useGatewaySyncLogs,
	useRefreshGatewayProviders,
	useRefreshGatewayRuleProviders,
	useSelectGatewayProxy,
	useTestGatewayProxyDelay,
} from "@/queries";

export const Route = createFileRoute("/mihomo")({
	component: MihomoPage,
});

type TabId = "proxies" | "providers" | "connections" | "rules";

const EXPORT_PRESETS = [
	{
		name: "Pool-Relay（住宅前置 / 高稳中转 Top 6）",
		params:
			"target=clash&sort=score&max_latency=800&min_speed=1024&exclude_subs=CF&top=6&fallback_top=4",
	},
	{
		name: "Pool-AI（OpenAI / Gemini 洁净节点 Top 8）",
		params:
			"target=clash&sort=score&platforms=openai,gemini&max_latency=1500&min_speed=512&exclude_subs=CF&top=8&fallback_top=5",
	},
	{
		name: "Pool-Fast（高速流媒体 / 下载 Top 8）",
		params:
			"target=clash&sort=speed_desc&min_speed=1536&exclude_subs=CF&top=8&fallback_top=5",
	},
	{
		name: "Pool-General（日常通用 Top 10，排除高倍率）",
		params:
			"target=clash&sort=score&max_latency=1000&exclude_subs=CF&exclude_name=(?i)x[2-9][.]0|x1[.]5&top=10&fallback_top=8",
	},
];

function delayTone(delay: number, alive: boolean) {
	if (!alive) return "danger" as const;
	if (delay <= 0) return "neutral" as const;
	if (delay < 250) return "success" as const;
	if (delay < 600) return "warning" as const;
	return "danger" as const;
}

const EMPTY_SPARK: number[] = [0, 0];
const EMPTY_PROVIDERS: gateway.ProviderSummary[] = [];
const EMPTY_SYNC_LOGS: gateway.SyncLogEntry[] = [];
const EMPTY_DEVICES: gateway.DeviceAlias[] = [];

function MihomoPage() {
	const navigate = useNavigate();
	const [tab, setTab] = useState<TabId>("proxies");
	const [proxySearch, setProxySearch] = useState("");
	const [ruleProviderSearch, setRuleProviderSearch] = useState("");
	const [connSearch, setConnSearch] = useState("");
	const [closeAllOpen, setCloseAllOpen] = useState(false);
	const [aliasTarget, setAliasTarget] = useState<DeviceAliasTarget | null>(null);
	const [aliasOpen, setAliasOpen] = useState(false);
	const [speedHistory, setSpeedHistory] = useState<number[]>([]);
	const [origin, setOrigin] = useState("");
	const devicesQuery = useGatewayDevices(tab === "connections");

	const deviceMap = useMemo(() => {
		const map = new Map<string, gateway.DeviceAlias>();
		for (const d of devicesQuery.data?.devices ?? EMPTY_DEVICES) {
			map.set(d.ip, d);
		}
		return map;
	}, [devicesQuery.data]);

	const statusQuery = useGatewayStatus(4000);
	const configQuery = useGatewayConfig();
	const proxiesQuery = useGatewayProxies();
	const providersQuery = useGatewayProviders();
	const ruleProvidersQuery = useGatewayRuleProviders(tab === "providers");
	const syncLogsQuery = useGatewaySyncLogs(20);
	const connectionsQuery = useGatewayConnections(tab === "connections");
	const rulesQuery = useGatewayRules(tab === "rules");
	const apiKeyQuery = useAPIKey();

	const selectMut = useSelectGatewayProxy();
	const delayMut = useTestGatewayProxyDelay();
	const refreshMut = useRefreshGatewayProviders();
	const refreshRuleProvidersMut = useRefreshGatewayRuleProviders();
	const closeConnMut = useCloseGatewayConnection();
	const closeAllMut = useCloseAllGatewayConnections();

	const status = statusQuery.data;
	const audit = proxiesQuery.data?.claude_audit ?? status?.claude_audit;
	const claudeGuardEnabled =
		configQuery.data?.config.claude_guard_enabled ?? true;

	useEffect(() => {
		setOrigin(window.location.origin);
	}, []);

	useEffect(() => {
		const bps = status?.collector.down_speed_bps;
		if (bps === undefined) return;
		setSpeedHistory((prev) => [...prev.slice(-23), bps]);
	}, [status?.collector.down_speed_bps]);

	const filteredGroups = useMemo(() => {
		const groups = proxiesQuery.data?.groups ?? [];
		const q = proxySearch.trim().toLowerCase();
		if (!q) return groups;
		return groups.filter(
			(g) =>
				g.name.toLowerCase().includes(q) ||
				g.now.toLowerCase().includes(q) ||
				g.candidates.some((c) => c.name.toLowerCase().includes(q)),
		);
	}, [proxiesQuery.data, proxySearch]);

	const filteredRuleProviders = useMemo(() => {
		const list = ruleProvidersQuery.data?.providers ?? [];
		const q = ruleProviderSearch.trim().toLowerCase();
		if (!q) return list;
		return list.filter(
			(rp) =>
				rp.name.toLowerCase().includes(q) ||
				rp.behavior.toLowerCase().includes(q),
		);
	}, [ruleProvidersQuery.data, ruleProviderSearch]);

	const filteredConnections = useMemo(() => {
		const list = connectionsQuery.data?.connections ?? [];
		const q = connSearch.trim().toLowerCase();
		if (!q) return list;
		return list.filter(
			(c) =>
				c.host.toLowerCase().includes(q) ||
				c.dest_ip.toLowerCase().includes(q) ||
				c.source_ip.toLowerCase().includes(q) ||
				(c.device_name ?? "").toLowerCase().includes(q) ||
				(c.device_site ?? "").toLowerCase().includes(q) ||
				(c.inbound_name ?? "").toLowerCase().includes(q) ||
				c.outbound.toLowerCase().includes(q) ||
				c.rule_group.toLowerCase().includes(q) ||
				c.process.toLowerCase().includes(q),
		);
	}, [connectionsQuery.data, connSearch]);

	const handleRefreshAll = (providers: string[] = []) => {
		refreshMut.mutate(providers, {
			onSuccess: (res) => {
				toast.success(
					`已下发刷新 (${res.sync_log.providers.join(", ") || "全部"})`,
				);
			},
			onError: (err) =>
				toast.error(isApiError(err) ? err.message : "Mihomo 刷新失败"),
		});
	};

	const handleRefreshRuleProviders = (providers: string[] = []) => {
		refreshRuleProvidersMut.mutate(providers, {
			onSuccess: (res) => {
				if (res.failed.length > 0) {
					toast.warning(
						`已刷新 ${res.refreshed.length} 个规则集，${res.failed.length} 个失败`,
					);
				} else {
					toast.success(
						`已刷新 ${res.refreshed.length} 个规则集（${res.duration_ms} ms）`,
					);
				}
			},
			onError: (err) =>
				toast.error(isApiError(err) ? err.message : "刷新规则集失败"),
		});
	};

	const handleSelect = (group: string, target: string) => {
		selectMut.mutate(
			{ group, target },
			{
				onSuccess: () => toast.success(`${group} 已切换到 ${target}`),
				onError: (err) =>
					toast.error(isApiError(err) ? err.message : "切换节点失败"),
			},
		);
	};

	const handleDelay = (name: string) => {
		delayMut.mutate(
			{ name },
			{
				onSuccess: (res) => toast.success(`${res.name}: ${res.delay_ms} ms`),
				onError: (err) =>
					toast.error(isApiError(err) ? err.message : "测延迟失败"),
			},
		);
	};

	const connectionColumns = useMemo<TableColumn<gateway.ConnectionItem>[]>(
		() => [
			{
				key: "host",
				header: "目标主机",
				sortable: true,
				width: "260px",
				sortValue: (c) => c.host || c.dest_ip,
				cell: (c) => (
					<div className="min-w-0">
						<p className="truncate font-medium">
							{c.host || c.dest_ip}:{c.dest_port}
						</p>
						<p className="truncate text-[11px] text-muted-foreground">
							{c.rule}
							{c.rule_payload ? ` (${c.rule_payload})` : ""}
						</p>
					</div>
				),
			},
			{
				key: "source_ip",
				header: "来源",
				sortable: true,
				width: "220px",
				cell: (c) => {
					const alias = deviceMap.get(c.source_ip);
					const displayName =
						c.device_name || alias?.display_name || c.source_ip || "—";
					const site = c.device_site || alias?.site;
					return (
						<div className="min-w-0">
							<div className="flex items-center gap-1.5">
								<span className="truncate font-medium" title={displayName}>
									{displayName}
								</span>
								{site && (
									<Badge tone="neutral" className="shrink-0 text-[10px]">
										{site}
									</Badge>
								)}
								{c.source_ip && (
									<IconButton
										label={`编辑 ${c.source_ip} 备注`}
										icon={<Pencil className="size-3" />}
										onClick={() => {
											setAliasTarget({
												ip: c.source_ip,
												customName: alias?.custom_name,
												dhcpHostname: alias?.dhcp_hostname,
												routerComment: alias?.router_comment,
												site,
											});
											setAliasOpen(true);
										}}
									/>
								)}
							</div>
							<p className="truncate font-mono text-[11px] text-muted-foreground">
								{c.source_ip || "—"}
								{c.inbound_name ? ` · ${c.inbound_name}` : ""}
								{c.process ? ` · ${c.process}` : ""}
							</p>
						</div>
					);
				},
			},
			{
				key: "rule_group",
				header: "业务组",
				sortable: true,
				width: "130px",
				cell: (c) => (
					<StatusBadge
						tone={c.rule_group === "Claude" ? "success" : "neutral"}
						label={c.rule_group}
						dot={false}
					/>
				),
			},
			{
				key: "outbound",
				header: "出站节点",
				sortable: true,
				width: "200px",
				cell: (c) => <span className="truncate font-medium">{c.outbound}</span>,
			},
			{
				key: "download",
				header: "上传 / 下载",
				sortable: true,
				align: "right",
				width: "170px",
				sortValue: (c) => c.upload + c.download,
				cell: (c) => (
					<span className="whitespace-nowrap tabular-nums text-xs">
						↑ {formatBytes(c.upload)} / ↓ {formatBytes(c.download)}
					</span>
				),
			},
			{
				key: "actions",
				header: "操作",
				align: "right",
				width: "76px",
				cell: (c) => (
					<IconButton
						label="断开连接"
						icon={<X className="size-3.5" />}
						onClick={() =>
							closeConnMut.mutate(c.id, {
								onSuccess: () => toast.success("连接已断开"),
							})
						}
					/>
				),
			},
		],
		[closeConnMut],
	);

	const syncLogColumns = useMemo<TableColumn<gateway.SyncLogEntry>[]>(
		() => [
			{
				key: "created_at",
				header: "时间",
				sortable: true,
				width: "170px",
				cell: (log) => (
					<span className="whitespace-nowrap text-xs">
						{new Date(log.created_at).toLocaleString()}
					</span>
				),
			},
			{
				key: "trigger_type",
				header: "触发方式",
				width: "100px",
				cell: (log) => (
					<Badge tone="neutral">{log.trigger_type}</Badge>
				),
			},
			{
				key: "status",
				header: "状态",
				width: "110px",
				cell: (log) => (
					<AnimatedBadge
						size="sm"
						status={
							log.status === "succeeded"
								? "success"
								: log.status === "partial"
									? "warning"
									: "danger"
						}
					>
						{log.status}
					</AnimatedBadge>
				),
			},
			{
				key: "providers",
				header: "订阅池",
				width: "240px",
				cell: (log) => (
					<span className="truncate text-xs">
						{log.providers.join(", ") || "—"}
					</span>
				),
			},
			{
				key: "duration_ms",
				header: "耗时",
				align: "right",
				width: "90px",
				cell: (log) => (
					<span className="tabular-nums text-xs">{log.duration_ms} ms</span>
				),
			},
			{
				key: "error_message",
				header: "信息",
				cell: (log) => (
					<span className="truncate text-xs text-muted-foreground">
						{log.error_message || "OK"}
					</span>
				),
			},
		],
		[],
	);

	const apiKey = apiKeyQuery.data?.api_key ?? "";

	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-7xl pb-12">
				<PageHeader
					title="Mihomo 控制与调度台"
					description="实时策略组切换、测速结果一键下发、分流规则热编辑与 Claude 住宅双向隔离审计。"
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<Button
								variant="outline"
								onClick={() => void navigate({ to: "/settings/gateway" })}
							>
								<Settings2 className="size-4" />
								网关配置
							</Button>
							<Button
								loading={refreshMut.isPending}
								onClick={() => handleRefreshAll([])}
							>
								<RefreshCw className="size-4" />
								一键下发刷新
							</Button>
						</div>
					}
				/>

				{/* Top KPI Strip */}
				<div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<Card className="p-4">
						<div className="flex items-center justify-between gap-2">
							<span className="text-xs text-muted-foreground">Mihomo 状态</span>
							<AnimatedBadge
								size="sm"
								status={status?.mihomo_reachable ? "success" : "danger"}
								pulse={Boolean(status?.collector.connected)}
							>
								{status?.mihomo_reachable ? "在线" : "不可达"}
							</AnimatedBadge>
						</div>
						<p className="mt-2 truncate text-sm font-semibold">
							{status?.mihomo_version || status?.mihomo_error || "检测中..."}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							采集器：{status?.collector.connected ? "WS 实时在线" : "离线"}
						</p>
					</Card>

					<Card className="p-4">
						<div className="flex items-center justify-between gap-2">
							<span className="text-xs text-muted-foreground">
								实时速率 ·{" "}
								<NumberTicker
									value={status?.collector.active_conns ?? 0}
									duration={0.4}
								/>{" "}
								连接
							</span>
						</div>
						<div className="mt-2 flex items-center justify-between gap-3">
							<div className="min-w-0 space-y-0.5 text-sm font-semibold tabular-nums">
								<div className="flex items-center gap-1 text-primary">
									<ArrowDown className="size-3.5" />
									{formatRateBps(status?.collector.down_speed_bps ?? 0)}
								</div>
								<div className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
									<ArrowUp className="size-3" />
									{formatRateBps(status?.collector.up_speed_bps ?? 0)}
								</div>
							</div>
							<div className="w-24 shrink-0">
								<Sparkline
									data={speedHistory.length >= 2 ? speedHistory : EMPTY_SPARK}
									label="实时下行速率"
									variant="area"
									color="var(--primary)"
									height={34}
									formatValue={formatRateBps}
								/>
							</div>
						</div>
					</Card>

					<Card className="p-4">
						<div className="flex items-center justify-between gap-2">
							<span className="text-xs text-muted-foreground">
								Claude 住宅双向隔离
							</span>
							<AnimatedBadge
								size="sm"
								status={
									audit?.fail_closed_blocked
										? "warning"
										: audit?.compliant
											? "success"
											: "danger"
								}
								icon={
									audit?.compliant ? (
										<ShieldCheck className="size-3" />
									) : (
										<ShieldAlert className="size-3" />
									)
								}
							>
								{audit?.fail_closed_blocked
									? "已熔断禁访"
									: audit?.compliant
										? "合规锁定"
										: "存在越界"}
							</AnimatedBadge>
						</div>
						<p className="mt-2 truncate text-sm font-semibold">
							Claude → {audit?.claude_exit || "未找到"}
						</p>
						<p className="mt-1 truncate text-xs text-muted-foreground">
							住宅前置：{audit?.relay_group_now || "—"}
						</p>
					</Card>

					<Card className="p-4">
						<div className="flex items-center justify-between gap-2">
							<span className="text-xs text-muted-foreground">最近下发同步</span>
							{status?.last_sync && (
								<AnimatedBadge
									size="sm"
									status={
										status.last_sync.status === "succeeded"
											? "success"
											: status.last_sync.status === "partial"
												? "warning"
												: "danger"
									}
								>
									{status.last_sync.trigger_type} · {status.last_sync.status}
								</AnimatedBadge>
							)}
						</div>
						<p className="mt-2 truncate text-sm font-semibold">
							{status?.last_sync
								? `${status.last_sync.providers.join(", ") || "全部"}`
								: "暂无同步记录"}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							{status?.last_sync
								? new Date(status.last_sync.created_at).toLocaleString()
								: "巡检完成后自动触发刷新"}
						</p>
					</Card>
				</div>

				{audit && !audit.compliant && audit.issues.length > 0 && (
					<Alert variant="destructive" className="mb-6">
						<AlertIcon>
							<AlertTriangle className="size-4" />
						</AlertIcon>
						<AlertContent>
							<AlertTitle>
								Claude 住宅隔离审计异常（请检查 Mihomo 配置与策略组）
							</AlertTitle>
							<AlertDescription>
								<ul className="mt-1 list-inside list-disc space-y-1 text-xs">
									{audit.issues.map((issue) => (
										<li key={issue}>{issue}</li>
									))}
								</ul>
							</AlertDescription>
						</AlertContent>
					</Alert>
				)}

				<Tabs
					value={tab}
					onValueChange={(v) => setTab(v as TabId)}
					variant="pill"
					className="space-y-5"
				>
					<TabsList aria-label="Mihomo 工作台标签" className="border-b border-border pb-3">
						<TabsTrigger value="proxies" icon={<Server className="size-3.5" />}>
							代理组与切换
						</TabsTrigger>
						<TabsTrigger value="rules" icon={<RouteIcon className="size-3.5" />}>
							分流规则（实时修改）
						</TabsTrigger>
						<TabsTrigger
							value="providers"
							icon={<Database className="size-3.5" />}
						>
							订阅池与规则集
						</TabsTrigger>
						<TabsTrigger
							value="connections"
							icon={<Activity className="size-3.5" />}
						>
							实时连接
						</TabsTrigger>
					</TabsList>

					<TabsContent value="proxies" className="space-y-4">
						{tab === "proxies" && (
							<>
								<Toolbar
									actions={
										<Button
											variant="outline"
											size="sm"
											onClick={() => void proxiesQuery.refetch()}
											loading={proxiesQuery.isFetching}
										>
											<RefreshCw className="size-3.5" />
											刷新状态
										</Button>
									}
								>
									<SearchInput
										label="搜索策略组"
										value={proxySearch}
										onClear={() => setProxySearch("")}
										onChange={(e) => setProxySearch(e.target.value)}
										placeholder="搜索策略组或节点名称..."
										className="w-full min-w-[220px] max-w-sm"
									/>
								</Toolbar>

								{proxiesQuery.isLoading ? (
									<div className="grid gap-4 md:grid-cols-2">
										{[0, 1, 2, 3].map((k) => (
											<Skeleton key={k} className="h-48 rounded-2xl" />
										))}
									</div>
								) : filteredGroups.length === 0 ? (
									<EmptyState
										title="没有匹配的策略组"
										description="调整搜索关键字后再试。"
									/>
								) : (
									<div className="grid gap-4 lg:grid-cols-2">
										{filteredGroups.map((group) => (
											<ProxyGroupCard
												key={group.name}
												group={group}
												switching={selectMut.isPending}
												testingDelay={delayMut.isPending}
												onSelect={(target) => handleSelect(group.name, target)}
												onTestDelay={(name) => handleDelay(name)}
											/>
										))}
									</div>
								)}
							</>
						)}
					</TabsContent>

					<TabsContent value="rules">
						{tab === "rules" && (
							<RulesWorkbench
								data={rulesQuery.data}
								loading={rulesQuery.isLoading}
								fetching={rulesQuery.isFetching}
								claudeGuardEnabled={claudeGuardEnabled}
								onRefresh={() => void rulesQuery.refetch()}
							/>
						)}
					</TabsContent>

					<TabsContent value="providers" className="space-y-6">
						{tab === "providers" && (
							<>
								<Panel
									title="Mihomo Proxy Providers（节点池）"
									description="每次 NodePlane 巡检完成后自动同步，也可单独点击刷新。"
									actions={
										<Button
											size="sm"
											loading={refreshMut.isPending}
											onClick={() => handleRefreshAll([])}
										>
											<RefreshCw className="size-3.5" />
											刷新全部节点池
										</Button>
									}
								>
									<div className="grid gap-3 md:grid-cols-2">
										{(providersQuery.data?.providers ?? EMPTY_PROVIDERS).map((p) => (
											<div
												key={p.name}
												className="flex items-center justify-between rounded-xl border border-border bg-card/40 p-3.5"
											>
												<div className="min-w-0">
													<div className="flex items-center gap-2">
														<span className="text-sm font-medium">{p.name}</span>
														<StatusBadge
															tone="neutral"
															label={p.vehicle_type}
															dot={false}
														/>
													</div>
													<p className="mt-1 text-xs text-muted-foreground">
														存活 {p.alive_count} / {p.proxy_count} · 更新于{" "}
														{p.updated_at
															? new Date(p.updated_at).toLocaleString()
															: "—"}
													</p>
												</div>
												<Button
													size="sm"
													variant="outline"
													loading={refreshMut.isPending}
													onClick={() => handleRefreshAll([p.name])}
												>
													<RefreshCw className="size-3.5" />
													刷新
												</Button>
											</div>
										))}
									</div>
								</Panel>

								<Panel
									title="Mihomo Rule Providers（远程规则集）"
									description={`共 ${ruleProvidersQuery.data?.providers.length ?? 0} 个规则集，可零断流单独刷新或全量拉取。`}
									actions={
										<Button
											size="sm"
											variant="outline"
											loading={refreshRuleProvidersMut.isPending}
											onClick={() => handleRefreshRuleProviders([])}
										>
											<RefreshCw className="size-3.5" />
											刷新全部规则集
										</Button>
									}
								>
									<div className="space-y-3">
										<SearchInput
											label="搜索规则集"
											value={ruleProviderSearch}
											onClear={() => setRuleProviderSearch("")}
											onChange={(e) => setRuleProviderSearch(e.target.value)}
											placeholder="筛选规则集名称或 behavior..."
											className="max-w-sm"
										/>
										{ruleProvidersQuery.isLoading ? (
											<Skeleton className="h-32 w-full rounded-xl" />
										) : filteredRuleProviders.length === 0 ? (
											<EmptyState title="没有匹配的规则集" />
										) : (
											<div className="grid max-h-80 gap-2.5 overflow-y-auto pr-1 md:grid-cols-2 lg:grid-cols-3">
												{filteredRuleProviders.map((rp) => (
													<div
														key={rp.name}
														className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card/40 p-3 text-xs"
													>
														<div className="min-w-0">
															<p className="truncate font-medium">{rp.name}</p>
															<p className="mt-1 truncate text-[11px] text-muted-foreground">
																{rp.behavior} · {rp.rule_count} 条
															</p>
														</div>
														<Button
															size="sm"
															variant="ghost"
															loading={refreshRuleProvidersMut.isPending}
															onClick={() => handleRefreshRuleProviders([rp.name])}
														>
															<RefreshCw className="size-3" />
														</Button>
													</div>
												))}
											</div>
										)}
									</div>
								</Panel>

								<Panel
									title="分场景质量门禁导出 URL"
									description="基于 NodePlane 综合评分与平台解锁精筛 Top-N 节点，供 Mihomo proxy-providers 直接拉取。"
								>
									<div className="space-y-2.5">
										{EXPORT_PRESETS.map((preset) => {
											const fullUrl = `${origin}/api/export/all?token=${apiKey}&${preset.params}`;
											return (
												<div
													key={preset.name}
													className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/40 p-3"
												>
													<div className="min-w-0 flex-1">
														<p className="text-xs font-medium">{preset.name}</p>
														<code className="mt-1 block truncate font-mono text-[11px] text-muted-foreground">
															{fullUrl}
														</code>
													</div>
													<CopyButton text={fullUrl} label={`复制 ${preset.name}`} />
												</div>
											);
										})}
									</div>
								</Panel>

								<Panel title="同步下发历史">
									<Table
										data={syncLogsQuery.data?.logs ?? EMPTY_SYNC_LOGS}
										columns={syncLogColumns}
										getRowId={(r) => String(r.id)}
										height={320}
										rowHeight={46}
										emptyState={<EmptyState title="暂无同步下发记录" />}
									/>
								</Panel>
							</>
						)}
					</TabsContent>

					<TabsContent value="connections">
						{tab === "connections" && (
							<Panel
								title="实时活跃连接"
								description={`当前 ${filteredConnections.length} 条连接（每 3 秒自动刷新）`}
								actions={
									<Button
										variant="outline"
										size="sm"
										className="text-danger"
										onClick={() => setCloseAllOpen(true)}
									>
										<Trash2 className="size-3.5" />
										断开全部连接
									</Button>
								}
							>
								<div className="space-y-4">
									<SearchInput
										label="搜索实时连接"
										value={connSearch}
										onClear={() => setConnSearch("")}
										onChange={(e) => setConnSearch(e.target.value)}
										placeholder="过滤域名、源 IP、出站节点、规则组..."
										className="max-w-sm"
									/>
									<Table
										data={filteredConnections}
										columns={connectionColumns}
										getRowId={(c) => c.id}
										loading={connectionsQuery.isLoading}
										height={480}
										rowHeight={56}
										emptyState={<EmptyState title="当前没有匹配的活跃连接" />}
									/>
								</div>
							</Panel>
						)}
					</TabsContent>
				</Tabs>

				<DeviceAliasDrawer
					open={aliasOpen}
					onOpenChange={setAliasOpen}
					target={aliasTarget}
				/>

				<ConfirmDialog
					open={closeAllOpen}
					onOpenChange={setCloseAllOpen}
					title="断开所有活跃连接？"
					description="这会中断当前正在通过 Mihomo 转发的所有活动 TCP/UDP 连接。"
					confirmLabel="确认断开"
					pending={closeAllMut.isPending}
					onConfirm={() =>
						closeAllMut.mutate(undefined, {
							onSuccess: () => {
								toast.success("已断开所有活跃连接");
								setCloseAllOpen(false);
							},
						})
					}
				/>
			</Page>
		</div>
	);
}

function ProxyGroupCard({
	group,
	switching,
	testingDelay,
	onSelect,
	onTestDelay,
}: {
	group: gateway.ProxyGroup;
	switching: boolean;
	testingDelay: boolean;
	onSelect: (target: string) => void;
	onTestDelay: (name: string) => void;
}) {
	const isSelector = group.type.toLowerCase() === "selector";
	return (
		<Card className="p-4">
			<CardHeader className="mb-3">
				<div className="min-w-0">
					<div className="flex flex-wrap items-center gap-2">
						<CardTitle>{group.name}</CardTitle>
						<Badge tone="neutral">{group.type}</Badge>
						{group.is_claude_group && (
							<AnimatedBadge
								size="sm"
								status="success"
								icon={<Lock className="size-3" />}
							>
								仅限住宅节点
							</AnimatedBadge>
						)}
					</div>
					<CardDescription className="truncate">
						当前出站：
						<span className="font-medium text-foreground">
							{group.now || "—"}
						</span>
					</CardDescription>
				</div>
				<Button
					size="sm"
					variant="ghost"
					disabled={testingDelay}
					onClick={() => onTestDelay(group.now || group.name)}
				>
					<Gauge className="size-3.5" />
					测延迟
				</Button>
			</CardHeader>

			<CardContent className="grid max-h-64 gap-1.5 overflow-y-auto pr-1">
				{group.candidates.map((item) => {
					const active = group.now === item.name;
					const blocked = Boolean(item.blocked_reason);
					const rowContent = (
						<div
							className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition-colors ${
								active
									? "border-primary/50 bg-primary/8"
									: blocked
										? "border-border/50 bg-muted/40 opacity-60"
										: "border-border/70 bg-background/60"
							}`}
						>
							<div className="min-w-0 flex-1">
								<div className="flex items-center gap-1.5">
									{active && (
										<CheckCircle2 className="size-3.5 shrink-0 text-primary" />
									)}
									<span className="truncate font-medium">{item.name}</span>
									{item.is_residential && (
										<Badge tone="info" className="px-1.5 py-0.5 text-[10px]">
											住宅
										</Badge>
									)}
								</div>
								<div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
									{item.speed_kbps > 0 && (
										<span>{formatSpeed(item.speed_kbps)}</span>
									)}
									{item.unlocked_platforms.slice(0, 4).map((p) => (
										<span
											key={p}
											className="rounded bg-muted px-1 py-0.5 text-[10px]"
										>
											{p}
										</span>
									))}
									{blocked && (
										<span className="text-danger">{item.blocked_reason}</span>
									)}
								</div>
							</div>

							<div className="flex shrink-0 items-center gap-1.5">
								<Badge tone={delayTone(item.delay_ms, item.alive)}>
									{!item.alive
										? "离线"
										: item.delay_ms > 0
											? `${item.delay_ms}ms`
											: "—"}
								</Badge>
								{isSelector && (
									<Button
										size="sm"
										variant={active ? "secondary" : "outline"}
										disabled={switching || active || blocked}
										onClick={() => onSelect(item.name)}
									>
										{active ? "当前" : "切换"}
									</Button>
								)}
							</div>
						</div>
					);

					return blocked && item.blocked_reason ? (
						<Tooltip key={item.name} content={item.blocked_reason}>
							{rowContent}
						</Tooltip>
					) : (
						<div key={item.name}>{rowContent}</div>
					);
				})}
			</CardContent>
		</Card>
	);
}
