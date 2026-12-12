import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
	Activity,
	AlertTriangle,
	ArrowDown,
	ArrowUp,
	CheckCircle2,
	Database,
	Gauge,
	Loader2,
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
import { Sparkline } from "@/components/charts/sparkline";
import {
	DeviceAliasDrawer,
	type DeviceAliasTarget,
} from "@/components/gateway/device-alias-drawer";
import { RulesWorkbench } from "@/components/gateway/rules-workbench";
import {
	CopyButton,
	IconButton,
	Page,
	PageHeader,
	Panel,
	SearchInput,
	StatusBadge,
	Toolbar,
} from "@/components/layout-primitives";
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
import { RequestError } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip } from "@/components/ui/tooltip";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { formatBytes, formatRateBps, formatSpeed } from "@/lib/format";
import { usePageCommands } from "@/lib/shortcuts";
import { toast } from "@/lib/toast";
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
		name: "Pool-AI（OpenAI / Gemini 高速节点 Top 8）",
		params:
			"target=clash&sort=speed_desc&platforms=openai,gemini&max_latency=1500&min_speed=512&exclude_subs=CF&top=8&fallback_top=5",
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

const SYNC_TRIGGER_LABELS: Record<string, string> = {
	manual: "手动触发",
	scheduled: "定时巡检",
	auto: "自动联动",
	check: "检测联动",
};

const SYNC_STATUS_LABELS: Record<string, string> = {
	succeeded: "成功",
	success: "成功",
	ok: "成功",
	partial: "部分成功",
	failed: "失败",
};

function isSyncSuccess(raw: string): boolean {
	const s = raw.toLowerCase();
	return s === "succeeded" || s === "success" || s === "ok";
}

const GROUP_TYPE_META: Record<string, { label: string; hint: string }> = {
	selector: { label: "手动选择", hint: "手动指定该策略组使用的出站节点" },
	urltest: { label: "自动测速", hint: "定期测速并自动切换到最低延迟节点" },
	fallback: { label: "故障转移", hint: "按顺序优先使用第一个可用节点" },
	loadbalance: { label: "负载均衡", hint: "按规则在多个可用节点间分摊连接" },
	relay: { label: "链式代理", hint: "按顺序串联多个节点进行多跳转发" },
};

function labelSyncTrigger(raw: string): string {
	return SYNC_TRIGGER_LABELS[raw.toLowerCase()] ?? raw;
}

function labelSyncStatus(raw: string): string {
	return SYNC_STATUS_LABELS[raw.toLowerCase()] ?? raw;
}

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
	const [aliasTarget, setAliasTarget] = useState<DeviceAliasTarget | null>(
		null,
	);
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
		setSpeedHistory((prev) =>
			prev.length === 0 ? [bps, bps] : [...prev.slice(-23), bps],
		);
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

	usePageCommands(
		"mihomo",
		useMemo(
			() => [
				{
					id: "mihomo:refresh-all",
					label: "一键下发刷新 Mihomo 订阅池",
					description: "立即触发所有 Proxy Providers 同步最新节点",
					keywords: ["refresh", "sync", "provider", "刷新"],
					icon: <RefreshCw className="size-4" />,
					run: () => handleRefreshAll([]),
				},
				{
					id: "mihomo:tab-proxies",
					label: "切换至「代理组与切换」",
					icon: <Server className="size-4" />,
					run: () => setTab("proxies"),
				},
				{
					id: "mihomo:tab-rules",
					label: "切换至「分流规则」",
					icon: <RouteIcon className="size-4" />,
					run: () => setTab("rules"),
				},
				{
					id: "mihomo:tab-providers",
					label: "切换至「订阅池与规则集」",
					icon: <Database className="size-4" />,
					run: () => setTab("providers"),
				},
				{
					id: "mihomo:tab-connections",
					label: "切换至「实时连接」",
					icon: <Activity className="size-4" />,
					run: () => setTab("connections"),
				},
				{
					id: "mihomo:gateway-settings",
					label: "打开 Mihomo 网关配置",
					icon: <Settings2 className="size-4" />,
					run: () => void navigate({ to: "/settings/gateway" }),
				},
			],
			[navigate],
		),
	);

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
					<span className="whitespace-nowrap text-xs tabular-nums">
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
					<span className="whitespace-nowrap text-xs tabular-nums">
						{new Date(log.created_at).toLocaleString("zh-CN")}
					</span>
				),
			},
			{
				key: "trigger_type",
				header: "触发方式",
				width: "100px",
				cell: (log) => (
					<Badge tone="neutral">{labelSyncTrigger(log.trigger_type)}</Badge>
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
							isSyncSuccess(log.status)
								? "success"
								: log.status === "partial"
									? "warning"
									: "danger"
						}
					>
						{labelSyncStatus(log.status)}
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
					<span className="text-xs tabular-nums">{log.duration_ms} ms</span>
				),
			},
			{
				key: "error_message",
				header: "信息",
				cell: (log) => (
					<span className="truncate text-muted-foreground text-xs">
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
					<Card size="compact" className="gap-1.5 p-4">
						<div className="flex items-center justify-between gap-2">
							<span className="text-muted-foreground text-xs">Mihomo 状态</span>
							<AnimatedBadge
								size="sm"
								status={status?.mihomo_reachable ? "success" : "danger"}
								pulse={Boolean(status?.collector.connected)}
							>
								{status?.mihomo_reachable ? "在线" : "不可达"}
							</AnimatedBadge>
						</div>
						<p className="mt-1 truncate font-semibold text-sm">
							{status?.mihomo_version || status?.mihomo_error || "检测中..."}
						</p>
						<p className="text-muted-foreground text-xs">
							采集器：{status?.collector.connected ? "WS 实时在线" : "离线"}
						</p>
					</Card>

					<Card size="compact" className="gap-1.5 p-4">
						<div className="flex items-center justify-between gap-2">
							<span className="text-muted-foreground text-xs">
								实时速率 ·{" "}
								<NumberTicker
									value={status?.collector.active_conns ?? 0}
									duration={0.4}
								/>{" "}
								连接
							</span>
						</div>
						<div className="mt-1 flex items-center justify-between gap-3">
							<div className="min-w-0 space-y-0.5 font-semibold text-sm tabular-nums">
								<div className="flex items-center gap-1 text-primary">
									<ArrowDown className="size-3.5" />
									{formatRateBps(status?.collector.down_speed_bps ?? 0)}
								</div>
								<div className="flex items-center gap-1 font-normal text-muted-foreground text-xs">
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

					<Card size="compact" className="gap-1.5 p-4">
						<div className="flex items-center justify-between gap-2">
							<span className="text-muted-foreground text-xs">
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
						<p className="mt-1 truncate font-semibold text-sm">
							Claude → {audit?.claude_exit || "未找到"}
						</p>
						<p className="truncate text-muted-foreground text-xs">
							住宅前置：{audit?.relay_group_now || "—"}
						</p>
					</Card>

					<Card size="compact" className="gap-1.5 p-4">
						<div className="flex items-center justify-between gap-2">
							<span className="text-muted-foreground text-xs">
								最近下发同步
							</span>
							{status?.last_sync && (
								<AnimatedBadge
									size="sm"
									status={
										isSyncSuccess(status.last_sync.status)
											? "success"
											: status.last_sync.status === "partial"
												? "warning"
												: "danger"
									}
								>
									{labelSyncTrigger(status.last_sync.trigger_type)} ·{" "}
									{labelSyncStatus(status.last_sync.status)}
								</AnimatedBadge>
							)}
						</div>
						<p className="mt-1 truncate font-semibold text-sm">
							{status?.last_sync
								? `${status.last_sync.providers.join(", ") || "全部"}`
								: "暂无同步记录"}
						</p>
						<p className="text-muted-foreground text-xs tabular-nums">
							{status?.last_sync
								? new Date(status.last_sync.created_at).toLocaleString("zh-CN")
								: "巡检完成后自动触发刷新"}
						</p>
					</Card>
				</div>

				{status && !status.mihomo_reachable && (
					<Alert variant="warning" className="mb-5">
						<AlertIcon>
							<AlertTriangle className="size-4" />
						</AlertIcon>
						<AlertContent>
							<AlertTitle>无法连接到 Mihomo Controller</AlertTitle>
							<AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
								<span>
									{status.mihomo_error ||
										"请确认 Mihomo 正在运行且外部控制 API 地址与密钥配置正确。"}
								</span>
								<div className="flex items-center gap-2">
									<Button
										size="sm"
										variant="outline"
										loading={statusQuery.isFetching}
										onClick={() => void statusQuery.refetch()}
									>
										重新检测
									</Button>
									<Button
										size="sm"
										onClick={() => void navigate({ to: "/settings/gateway" })}
									>
										检查网关配置
									</Button>
								</div>
							</AlertDescription>
						</AlertContent>
					</Alert>
				)}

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
					<TabsList aria-label="Mihomo 工作台标签" wrapperClassName="w-auto">
						<TabsTrigger value="proxies" icon={<Server className="size-3.5" />}>
							代理组与切换
						</TabsTrigger>
						<TabsTrigger
							value="rules"
							icon={<RouteIcon className="size-3.5" />}
						>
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
										onChange={(v) => setProxySearch(v)}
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
								) : proxiesQuery.isError ? (
									<RequestError
										compact
										title="无法获取代理策略组"
										description="连接 Mihomo Controller 失败，请确认网关状态后重试。"
										onRetry={() => void proxiesQuery.refetch()}
										retrying={proxiesQuery.isFetching}
									/>
								) : filteredGroups.length === 0 ? (
									<EmptyState
										title={
											proxySearch.trim() ? "没有匹配的策略组" : "暂无可用策略组"
										}
										description={
											proxySearch.trim()
												? "调整搜索关键字或清空筛选后再试。"
												: "Mihomo 未返回任何策略组，请检查配置文件。"
										}
										action={
											proxySearch.trim() ? (
												<Button
													size="sm"
													variant="outline"
													onClick={() => setProxySearch("")}
												>
													清空搜索
												</Button>
											) : undefined
										}
									/>
								) : (
									<div className="grid gap-4 lg:grid-cols-2">
										{filteredGroups.map((group) => (
											<ProxyGroupCard
												key={group.name}
												group={group}
												switchingTarget={
													selectMut.isPending &&
													selectMut.variables?.group === group.name
														? selectMut.variables.target
														: null
												}
												testingDelay={
													delayMut.isPending &&
													(delayMut.variables?.name === group.now ||
														delayMut.variables?.name === group.name)
												}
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
						{tab === "rules" &&
							(rulesQuery.isError && !rulesQuery.data ? (
								<RequestError
									compact
									title="分流规则加载失败"
									description="无法读取 Mihomo 运行时分流规则，请检查网关连通性。"
									onRetry={() => void rulesQuery.refetch()}
									retrying={rulesQuery.isFetching}
								/>
							) : (
								<RulesWorkbench
									data={rulesQuery.data}
									loading={rulesQuery.isLoading}
									fetching={rulesQuery.isFetching}
									claudeGuardEnabled={claudeGuardEnabled}
									onRefresh={() => void rulesQuery.refetch()}
								/>
							))}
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
											variant="outline"
											loading={refreshMut.isPending}
											onClick={() => handleRefreshAll([])}
										>
											<RefreshCw className="size-3.5" />
											刷新全部节点池
										</Button>
									}
								>
									<div className="grid gap-3 md:grid-cols-2">
										{(providersQuery.data?.providers ?? EMPTY_PROVIDERS).map(
											(p) => (
												<div
													key={p.name}
													className="flex items-center justify-between rounded-xl border border-border bg-card/40 p-3.5"
												>
													<div className="min-w-0">
														<div className="flex items-center gap-2">
															<span className="font-medium text-sm">
																{p.name}
															</span>
															<StatusBadge
																tone="neutral"
																label={p.vehicle_type}
																dot={false}
															/>
														</div>
														<p className="mt-1 text-muted-foreground text-xs">
															存活 {p.alive_count} / {p.proxy_count} · 更新于{" "}
															{p.updated_at
																? new Date(p.updated_at).toLocaleString("zh-CN")
																: "—"}
														</p>
													</div>
													<Button
														size="sm"
														variant="outline"
														loading={
															refreshMut.isPending &&
															(refreshMut.variables?.length === 0 ||
																Boolean(refreshMut.variables?.includes(p.name)))
														}
														onClick={() => handleRefreshAll([p.name])}
													>
														<RefreshCw className="size-3.5" />
														刷新
													</Button>
												</div>
											),
										)}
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
											onChange={(v) => setRuleProviderSearch(v)}
											placeholder="筛选规则集名称或类型（domain / ipcidr）…"
											className="max-w-sm"
										/>
										{ruleProvidersQuery.isLoading ? (
											<Skeleton className="h-32 w-full rounded-xl" />
										) : ruleProvidersQuery.isError ? (
											<RequestError
												compact
												title="远程规则集加载失败"
												onRetry={() => void ruleProvidersQuery.refetch()}
												retrying={ruleProvidersQuery.isFetching}
											/>
										) : filteredRuleProviders.length === 0 ? (
											<EmptyState
												title={
													ruleProviderSearch.trim()
														? "没有匹配的规则集"
														: "暂无远程规则集"
												}
												action={
													ruleProviderSearch.trim() ? (
														<Button
															size="sm"
															variant="outline"
															onClick={() => setRuleProviderSearch("")}
														>
															清空搜索
														</Button>
													) : undefined
												}
											/>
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
															aria-label={`刷新规则集 ${rp.name}`}
															loading={
																refreshRuleProvidersMut.isPending &&
																(refreshRuleProvidersMut.variables?.length ===
																	0 ||
																	Boolean(
																		refreshRuleProvidersMut.variables?.includes(
																			rp.name,
																		),
																	))
															}
															onClick={() =>
																handleRefreshRuleProviders([rp.name])
															}
														>
															<RefreshCw className="size-3" />
														</Button>
													</div>
												))}
											</div>
										)}
									</div>
								</Panel>

								<Disclosure
									icon={<Database className="size-3.5" />}
									title="分场景质量门禁导出 URL"
									summary={`${EXPORT_PRESETS.length} 个预设订阅池地址（供 Mihomo proxy-providers 拉取）`}
								>
									<div className="space-y-2.5">
										{EXPORT_PRESETS.map((preset) => {
											const fullUrl = `${origin}/api/export/all?token=${apiKey}&${preset.params}`;
											return (
												<div
													key={preset.name}
													className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background/70 p-3"
												>
													<div className="min-w-0 flex-1">
														<p className="font-medium text-xs">{preset.name}</p>
														<code className="mt-1 block truncate font-mono text-[11px] text-muted-foreground">
															{fullUrl}
														</code>
													</div>
													<CopyButton
														text={fullUrl}
														label={`复制 ${preset.name}`}
													/>
												</div>
											);
										})}
									</div>
								</Disclosure>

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
										onChange={(v) => setConnSearch(v)}
										placeholder="过滤域名、源 IP、出站节点、规则组..."
										className="max-w-sm"
									/>
									{connectionsQuery.isError ? (
										<RequestError
											compact
											title="无法获取实时连接"
											onRetry={() => void connectionsQuery.refetch()}
											retrying={connectionsQuery.isFetching}
										/>
									) : (
										<Table
											data={filteredConnections}
											columns={connectionColumns}
											getRowId={(c) => c.id}
											loading={connectionsQuery.isLoading}
											height={480}
											rowHeight={56}
											emptyState={
												<EmptyState
													title={
														connSearch.trim()
															? "没有匹配的活跃连接"
															: "当前没有活跃连接"
													}
													action={
														connSearch.trim() ? (
															<Button
																size="sm"
																variant="outline"
																onClick={() => setConnSearch("")}
															>
																清空搜索
															</Button>
														) : undefined
													}
												/>
											}
										/>
									)}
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

function delayTextClass(delay: number, alive: boolean): string {
	const tone = delayTone(delay, alive);
	switch (tone) {
		case "success":
			return "text-success-foreground";
		case "warning":
			return "text-warning";
		case "danger":
			return "text-danger";
		default:
			return "text-muted-foreground";
	}
}

function ProxyGroupCard({
	group,
	switchingTarget,
	testingDelay,
	onSelect,
	onTestDelay,
}: {
	group: gateway.ProxyGroup;
	switchingTarget: string | null;
	testingDelay: boolean;
	onSelect: (target: string) => void;
	onTestDelay: (name: string) => void;
}) {
	const isSelector = group.type.toLowerCase() === "selector";
	const typeMeta = GROUP_TYPE_META[group.type.toLowerCase()] ?? {
		label: group.type,
		hint: `策略组类型：${group.type}`,
	};
	const aliveCount = group.candidates.filter((c) => c.alive).length;

	return (
		<Card size="compact" className="gap-0 overflow-hidden p-0">
			<CardHeader className="gap-2 border-border/60 border-b px-4 py-3.5">
				<div className="min-w-0">
					<div className="flex flex-wrap items-center gap-1.5">
						<CardTitle className="text-[15px]">{group.name}</CardTitle>
						<Tooltip content={typeMeta.hint}>
							<Badge tone="neutral">{typeMeta.label}</Badge>
						</Tooltip>
						{group.is_claude_group && (
							<AnimatedBadge
								size="sm"
								status="success"
								icon={<Lock className="size-3" />}
							>
								仅限住宅
							</AnimatedBadge>
						)}
					</div>
					<CardDescription className="mt-1 flex items-center gap-2 text-xs">
						<span className="truncate">
							当前：
							<span className="font-medium text-foreground">
								{group.now || "—"}
							</span>
						</span>
						<span className="text-border-strong">·</span>
						<span className="shrink-0 tabular-nums">
							{aliveCount}/{group.candidates.length} 在线
						</span>
					</CardDescription>
				</div>
				<CardAction>
					<Button
						size="sm"
						variant="outline"
						loading={testingDelay}
						onClick={() => onTestDelay(group.now || group.name)}
					>
						<Gauge className="size-3.5" />
						测延迟
					</Button>
				</CardAction>
			</CardHeader>

			<CardContent className="subtle-scroll grid max-h-72 grid-cols-1 items-stretch gap-1.5 overflow-y-auto bg-background/40 p-3 sm:grid-cols-2">
				{group.candidates.map((item) => {
					const active = group.now === item.name;
					const blocked = Boolean(item.blocked_reason);
					const switching = switchingTarget === item.name;
					const clickable = isSelector && !active && !blocked && !switching;
					const extraPlatforms = Math.max(
						0,
						item.unlocked_platforms.length - 3,
					);
					const hasMeta =
						item.speed_kbps > 0 ||
						item.unlocked_platforms.length > 0 ||
						blocked;

					const tileClassName = `group relative flex h-full w-full flex-col justify-center gap-1 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
						active
							? "border-primary/60 bg-primary/[0.07] shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--primary)_18%,transparent)]"
							: blocked
								? "cursor-not-allowed border-border/50 bg-muted/35 opacity-55"
								: clickable
									? "cursor-pointer border-border/70 bg-background hover:border-primary/45 hover:bg-muted/40"
									: "border-border/60 bg-background/70"
					}`;

					const inner = (
						<>
							<div className="flex w-full items-center justify-between gap-2">
								<div className="flex min-w-0 items-center gap-1.5">
									{switching ? (
										<Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
									) : active ? (
										<CheckCircle2 className="size-3.5 shrink-0 text-primary" />
									) : (
										<span
											aria-hidden="true"
											className={`size-1.5 shrink-0 rounded-full ${
												item.alive ? "bg-success/75" : "bg-danger/65"
											}`}
										/>
									)}
									<span
										title={item.name}
										className={`truncate font-medium ${
											active ? "text-primary" : "text-foreground"
										}`}
									>
										{item.name}
									</span>
									{item.is_residential && (
										<span className="shrink-0 rounded bg-info-muted px-1 py-0.5 font-medium text-[10px] leading-none text-info">
											住宅
										</span>
									)}
								</div>
								<span
									className={`shrink-0 font-mono text-[11px] tabular-nums ${delayTextClass(
										item.delay_ms,
										item.alive,
									)}`}
								>
									{!item.alive
										? "离线"
										: item.delay_ms > 0
											? `${item.delay_ms}ms`
											: "—"}
								</span>
							</div>

							{hasMeta && (
								<div className="flex flex-wrap items-center gap-1 pl-3 text-[10px] text-muted-foreground">
									{item.speed_kbps > 0 && (
										<span className="tabular-nums">
											{formatSpeed(item.speed_kbps)}
										</span>
									)}
									{item.unlocked_platforms.slice(0, 3).map((p) => (
										<span
											key={p}
											className="rounded bg-muted px-1 py-0.5 text-[10px]"
										>
											{p}
										</span>
									))}
									{extraPlatforms > 0 && (
										<Tooltip
											content={item.unlocked_platforms.slice(3).join("、")}
										>
											<span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
												+{extraPlatforms}
											</span>
										</Tooltip>
									)}
									{blocked && (
										<span className="truncate text-danger">
											{item.blocked_reason}
										</span>
									)}
								</div>
							)}
						</>
					);

					const tile = isSelector ? (
						<button
							type="button"
							disabled={active || blocked || switching}
							onClick={() => onSelect(item.name)}
							className={tileClassName}
						>
							{inner}
						</button>
					) : (
						<div className={tileClassName}>{inner}</div>
					);

					return (
						<div key={item.name} className="flex min-w-0">
							{blocked && item.blocked_reason ? (
								<Tooltip content={item.blocked_reason}>{tile}</Tooltip>
							) : (
								tile
							)}
						</div>
					);
				})}
			</CardContent>
		</Card>
	);
}
