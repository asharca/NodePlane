import { createFileRoute } from "@tanstack/react-router";
import {
	ArrowDown,
	ArrowUp,
	Filter,
	Pencil,
	RefreshCw,
	Trash2,
	X,
} from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { LineChart } from "@/components/charts/line-chart";
import { Sparkline } from "@/components/charts/sparkline";
import { ActorAnalyticsPanel } from "@/components/gateway/actor-analytics-panel";
import {
	DeviceAliasDrawer,
	type DeviceAliasTarget,
} from "@/components/gateway/device-alias-drawer";
import { LiveActivityPanel } from "@/components/gateway/live-activity-panel";
import {
	IconButton,
	Page,
	PageHeader,
	Panel,
	StatusBadge,
} from "@/components/layout-primitives";
import {
	Alert,
	AlertAction,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import { NumberTicker } from "@/components/motion/number-ticker";
import { Table, type TableColumn } from "@/components/motion/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { RequestError } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { formatBytes } from "@/lib/format";
import { usePageCommands } from "@/lib/shortcuts";
import { toast } from "@/lib/toast";
import {
	useClearTraffic,
	useGatewayDevices,
	useGatewayProxyAccounts,
	useGatewayProxyClientIPs,
	useSyncDHCPDevices,
	useTrafficBreakdown,
	useTrafficSummary,
	useTrafficTimeseries,
} from "@/queries";

export const Route = createFileRoute("/traffic")({
	component: TrafficPage,
});

const RANGES = [
	{ value: "1h", label: "1小时" },
	{ value: "6h", label: "6小时" },
	{ value: "24h", label: "24小时" },
	{ value: "7d", label: "7天" },
	{ value: "14d", label: "14天" },
] as const;
type RangeValue = (typeof RANGES)[number]["value"];
const DIMENSIONS = [
	{ id: "outbound", label: "出站节点" },
	{ id: "rule_group", label: "业务策略组" },
	{ id: "host", label: "目标域名" },
	{ id: "source_ip", label: "来源设备 IP" },
	{ id: "public_ips", label: "公网来源 IP" },
	{ id: "process", label: "进程" },
	{ id: "proxy_accounts", label: "远程代理账号" },
] as const;

type DimensionId = (typeof DIMENSIONS)[number]["id"];

const EMPTY_POINTS: gateway.TrafficSeriesPoint[] = [];
const EMPTY_ROWS: gateway.TrafficBreakdownRow[] = [];
const EMPTY_ACCOUNTS: gateway.ProxyAccountItem[] = [];
const EMPTY_SOURCES: gateway.ProxySourceStatus[] = [];
const EMPTY_DEVICES: gateway.DeviceAlias[] = [];
const EMPTY_RECORDS: gateway.ProxyClientIPRecord[] = [];

function formatTimeAgo(iso: string) {
	if (!iso) return "—";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "—";
	return d.toLocaleString("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	});
}

function formatBucketLabel(iso: string, longRange: boolean) {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	if (longRange) {
		return d.toLocaleString("zh-CN", {
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		});
	}
	return d.toLocaleTimeString("zh-CN", {
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	});
}

function TrafficPage() {
	const [range, setRange] = useState<RangeValue>("24h");
	const [groupBy, setGroupBy] = useState<DimensionId>("outbound");
	const [aliasTarget, setAliasTarget] = useState<DeviceAliasTarget | null>(
		null,
	);
	const [aliasOpen, setAliasOpen] = useState(false);
	const [publicOnly, setPublicOnly] = useState(true);
	const [filters, setFilters] = useState({
		SourceIP: "",
		Host: "",
		Outbound: "",
		RuleGroup: "",
		Process: "",
	});
	const [clearOpen, setClearOpen] = useState(false);
	const [selectedActor, setSelectedActor] = useState<{
		kind: string;
		key: string;
	} | null>(null);
	const actorSectionRef = useRef<HTMLDivElement>(null);

	const handleSelectActorFromLive = useCallback((kind: string, key: string) => {
		setSelectedActor({ kind, key });
		actorSectionRef.current?.scrollIntoView({ behavior: "smooth" });
	}, []);

	const rangeParams: gateway.TrafficRangeParams = {
		Range: range,
		...filters,
	};

	const isProxyAccounts = groupBy === "proxy_accounts";
	const isSpecialView = isProxyAccounts || groupBy === "public_ips";

	const summaryQuery = useTrafficSummary(rangeParams);
	const tsQuery = useTrafficTimeseries(rangeParams);
	const breakdownQuery = useTrafficBreakdown(
		{
			...rangeParams,
			GroupBy: isSpecialView ? "outbound" : groupBy,
			Limit: 50,
		},
		!isSpecialView,
	);
	const devicesQuery = useGatewayDevices(groupBy === "source_ip");
	const syncDHCPMut = useSyncDHCPDevices();
	const proxyAccountsQuery = useGatewayProxyAccounts(
		{ Range: range, Source: "hysteria2" },
		isProxyAccounts,
	);
	const proxyClientIPsQuery = useGatewayProxyClientIPs(
		{ Range: range, PublicOnly: publicOnly },
		groupBy === "public_ips",
	);
	const clearMut = useClearTraffic();

	const summary = summaryQuery.data;
	const points = tsQuery.data?.points ?? EMPTY_POINTS;
	const rows = breakdownQuery.data?.rows ?? EMPTY_ROWS;
	const accounts = proxyAccountsQuery.data?.accounts ?? EMPTY_ACCOUNTS;
	const sourcesStatus =
		proxyAccountsQuery.data?.sources_status ?? EMPTY_SOURCES;
	const devicesList = devicesQuery.data?.devices ?? EMPTY_DEVICES;
	const clientIPRecords = proxyClientIPsQuery.data?.records ?? EMPTY_RECORDS;
	const deviceMap = useMemo(() => {
		const m = new Map<string, gateway.DeviceAlias>();
		for (const d of devicesList) m.set(d.ip, d);
		return m;
	}, [devicesList]);

	const maxRowTotal = Math.max(1, ...rows.map((r) => r.total_bytes));
	const maxAccountTotal = Math.max(
		1,
		...accounts.map((a) => a.range_total_bytes || a.cumulative_total_bytes),
	);

	const openAliasEditor = (ip: string, rowSite?: string) => {
		const known = deviceMap.get(ip);
		setAliasTarget({
			ip,
			customName: known?.custom_name ?? "",
			dhcpHostname: known?.dhcp_hostname ?? "",
			routerComment: known?.router_comment ?? "",
			site: known?.site ?? rowSite ?? "",
		});
		setAliasOpen(true);
	};

	const applyDrilldown = (label: string) => {
		if (!label || label === "(empty)") return;
		setFilters((prev) => {
			switch (groupBy) {
				case "outbound":
					return { ...prev, Outbound: prev.Outbound === label ? "" : label };
				case "rule_group":
					return { ...prev, RuleGroup: prev.RuleGroup === label ? "" : label };
				case "host":
					return { ...prev, Host: prev.Host === label ? "" : label };
				case "source_ip":
					return { ...prev, SourceIP: prev.SourceIP === label ? "" : label };
				case "process":
					return { ...prev, Process: prev.Process === label ? "" : label };
				case "proxy_accounts":
					return prev;
				case "public_ips":
					return prev;
			}
		});
	};

	const activeFilterEntries = [
		["SourceIP", "来源 IP", filters.SourceIP],
		["Host", "域名", filters.Host],
		["Outbound", "出站节点", filters.Outbound],
		["RuleGroup", "业务组", filters.RuleGroup],
		["Process", "进程", filters.Process],
	].filter(([, , val]) => Boolean(val)) as Array<
		[keyof typeof filters, string, string]
	>;

	const resetAllFilters = useCallback(() => {
		setFilters({
			SourceIP: "",
			Host: "",
			Outbound: "",
			RuleGroup: "",
			Process: "",
		});
	}, []);

	usePageCommands(
		"traffic",
		useMemo(
			() => [
				{
					id: "traffic:sync-dhcp",
					label: "同步路由器 DHCP 设备名称",
					description: "刷新内网 IP 对应的设备主机名与备注",
					keywords: ["dhcp", "device", "sync", "同步"],
					icon: <RefreshCw className="size-4" />,
					run: () =>
						syncDHCPMut.mutate(undefined, {
							onSuccess: (res) =>
								toast.success(
									`已从路由器同步 ${res.total_synced} 条 DHCP 设备记录`,
								),
							onError: (err) =>
								toast.error(isApiError(err) ? err.message : "DHCP 同步失败"),
						}),
				},
				{
					id: "traffic:range-1h",
					label: "流量时间范围：切换为最近 1 小时",
					keywords: ["1h", "range", "时间"],
					run: () => setRange("1h"),
				},
				{
					id: "traffic:range-24h",
					label: "流量时间范围：切换为最近 24 小时",
					keywords: ["24h", "range", "时间"],
					run: () => setRange("24h"),
				},
				{
					id: "traffic:range-7d",
					label: "流量时间范围：切换为最近 7 天",
					keywords: ["7d", "range", "时间"],
					run: () => setRange("7d"),
				},
				...(activeFilterEntries.length > 0
					? [
							{
								id: "traffic:reset-filters",
								label: "重置流量下钻筛选",
								keywords: ["reset", "filter", "筛选"],
								icon: <Filter className="size-4" />,
								run: resetAllFilters,
							},
						]
					: []),
			],
			[activeFilterEntries.length, resetAllFilters, syncDHCPMut],
		),
	);

	const chartData = useMemo(() => {
		const longRange = range === "7d" || range === "14d";
		const seen = new Map<string, number>();
		const categories = points.map((p) => {
			const base = formatBucketLabel(p.timestamp, longRange);
			const cnt = seen.get(base) ?? 0;
			seen.set(base, cnt + 1);
			return cnt === 0 ? base : `${base} (${cnt + 1})`;
		});
		const downloadValues = points.map((p) => p.download_bytes);
		const uploadValues = points.map((p) => p.upload_bytes);
		return {
			categories,
			series: [
				{
					id: "download",
					name: "下载",
					color: "var(--primary)",
					values: downloadValues,
				},
				{
					id: "upload",
					name: "上传",
					color: "#6366f1",
					values: uploadValues,
				},
			],
			downloadSpark: downloadValues.slice(-24),
			uploadSpark: uploadValues.slice(-24),
		};
	}, [points, range]);

	const breakdownColumns = useMemo<TableColumn<gateway.TrafficBreakdownRow>[]>(
		() => [
			{
				key: "label",
				header: groupBy === "source_ip" ? "设备与来源 IP" : "名称",
				sortable: true,
				width: groupBy === "source_ip" ? "300px" : "260px",
				cell: (r) => {
					if (groupBy !== "source_ip") {
						return (
							<button
								type="button"
								className="max-w-full truncate text-left font-medium hover:text-primary"
								onClick={() => applyDrilldown(r.label)}
							>
								{r.label}
							</button>
						);
					}
					const known = deviceMap.get(r.label);
					const name = r.display_name || known?.display_name || r.label;
					const site = r.site || known?.site || "";
					return (
						<div className="flex min-w-0 items-start justify-between gap-2">
							<div className="min-w-0 flex-1">
								<button
									type="button"
									className="w-full text-left hover:text-primary"
									onClick={() => applyDrilldown(r.label)}
								>
									<div className="flex items-center gap-1.5">
										<span className="truncate font-medium">{name}</span>
										{site && (
											<Badge tone="neutral" className="shrink-0 text-[10px]">
												{site}
											</Badge>
										)}
									</div>
									<p className="truncate font-mono text-[11px] text-muted-foreground">
										{r.label}
									</p>
								</button>
								{r.detail && (
									<button
										type="button"
										className="mt-0.5 text-left text-[10px] text-primary hover:underline"
										onClick={(e) => {
											e.stopPropagation();
											setGroupBy("public_ips");
										}}
									>
										{r.detail} → 查看公网来源
									</button>
								)}
							</div>
							<IconButton
								label={`编辑 ${r.label} 备注`}
								icon={<Pencil className="size-3.5" />}
								onClick={(e) => {
									e.stopPropagation();
									openAliasEditor(r.label, site);
								}}
							/>
						</div>
					);
				},
			},
			{
				key: "share",
				header: "占比",
				width: "200px",
				cell: (r) => {
					const pct = Math.max(
						2,
						Math.round((r.total_bytes / maxRowTotal) * 100),
					);
					return <Progress label={`${r.label} 占比`} value={pct} />;
				},
			},
			{
				key: "download_bytes",
				header: "下载",
				sortable: true,
				align: "right",
				width: "120px",
				cell: (r) => (
					<span className="tabular-nums">{formatBytes(r.download_bytes)}</span>
				),
			},
			{
				key: "upload_bytes",
				header: "上传",
				sortable: true,
				align: "right",
				width: "120px",
				cell: (r) => (
					<span className="text-muted-foreground tabular-nums">
						{formatBytes(r.upload_bytes)}
					</span>
				),
			},
			{
				key: "total_bytes",
				header: "总流量",
				sortable: true,
				align: "right",
				width: "130px",
				cell: (r) => (
					<button
						type="button"
						className="font-semibold tabular-nums hover:text-primary"
						onClick={() => applyDrilldown(r.label)}
					>
						{formatBytes(r.total_bytes)}
					</button>
				),
			},
		],
		[maxRowTotal, groupBy, deviceMap],
	);

	const accountColumns = useMemo<TableColumn<gateway.ProxyAccountItem>[]>(
		() => [
			{
				key: "account",
				header: "账号 / 备注",
				sortable: true,
				width: "220px",
				cell: (a) => (
					<div className="min-w-0">
						<p className="truncate font-medium">
							{a.user_display_name || a.account}
						</p>
						{a.user_display_name && a.user_display_name !== a.account ? (
							<p className="truncate font-mono text-[11px] text-muted-foreground">
								{a.account}
								{a.remark ? ` · ${a.remark}` : ""}
							</p>
						) : a.remark ? (
							<p className="truncate text-[11px] text-muted-foreground">
								({a.remark})
							</p>
						) : null}
						<p className="truncate text-[11px] text-muted-foreground">
							{`Hysteria2 · ${a.instance}`}
						</p>
					</div>
				),
			},
			{
				key: "online",
				header: "状态",
				sortable: true,
				width: "110px",
				sortValue: (a) => (a.online ? 1 : 0),
				cell: (a) => (
					<StatusBadge
						tone={a.online ? "success" : "neutral"}
						label={
							a.online
								? a.online_count > 1
									? `在线 (${a.online_count})`
									: "在线"
								: "离线"
						}
					/>
				),
			},
			{
				key: "share",
				header: "占比",
				width: "160px",
				cell: (a) => {
					const val = a.range_total_bytes || a.cumulative_total_bytes;
					const pct = Math.max(2, Math.round((val / maxAccountTotal) * 100));
					return <Progress label={`${a.account} 占比`} value={pct} />;
				},
			},
			{
				key: "range_download_bytes",
				header: `区间下载 (${range})`,
				sortable: true,
				align: "right",
				width: "120px",
				cell: (a) => (
					<span className="tabular-nums">
						{formatBytes(a.range_download_bytes)}
					</span>
				),
			},
			{
				key: "range_upload_bytes",
				header: `区间上传 (${range})`,
				sortable: true,
				align: "right",
				width: "120px",
				cell: (a) => (
					<span className="text-muted-foreground tabular-nums">
						{formatBytes(a.range_upload_bytes)}
					</span>
				),
			},
			{
				key: "cumulative_total_bytes",
				header: "累计总流量",
				sortable: true,
				align: "right",
				width: "130px",
				cell: (a) => (
					<span className="font-semibold tabular-nums">
						{formatBytes(a.cumulative_total_bytes || a.range_total_bytes)}
					</span>
				),
			},
			{
				key: "last_active_at",
				header: "最后活跃",
				sortable: true,
				align: "right",
				width: "130px",
				cell: (a) => (
					<span className="text-muted-foreground text-xs tabular-nums">
						{formatTimeAgo(a.last_active_at)}
					</span>
				),
			},
			{
				key: "client_ips",
				header: "公网来源 IP",
				width: "240px",
				cell: (a) => {
					if (!a.client_ips || a.client_ips.length === 0) {
						return <span className="text-muted-foreground">—</span>;
					}
					const shown = a.client_ips.slice(0, 2);
					const extra = a.client_ips.length - 2;
					return (
						<div className="flex flex-col gap-0.5">
							{shown.map((ip) => (
								<div key={ip.ip} className="flex items-center gap-1">
									<span className="font-mono text-xs">{ip.ip}</span>
									{ip.active ? (
										<span className="size-1.5 shrink-0 rounded-full bg-success" />
									) : ip.region ? (
										<span className="text-[10px] text-muted-foreground">
											{ip.region}
										</span>
									) : null}
								</div>
							))}
							{extra > 0 && (
								<span className="text-muted-foreground text-xs">+{extra}</span>
							)}
						</div>
					);
				},
			},
		],
		[maxAccountTotal, range],
	);

	const clientIPColumns = useMemo<TableColumn<gateway.ProxyClientIPRecord>[]>(
		() => [
			{
				key: "client_ip",
				header: "公网 IP / 归属地",
				sortable: true,
				width: "220px",
				cell: (r) => (
					<div className="min-w-0">
						<div className="flex items-center gap-1.5">
							<span className="font-mono text-sm">{r.client_ip}</span>
							<Badge tone={r.is_public ? "info" : "neutral"}>
								{r.is_public ? "公网" : "内网"}
							</Badge>
						</div>
						<p className="truncate text-[11px] text-muted-foreground">
							{r.region || "归属地识别中"}
						</p>
					</div>
				),
			},
			{
				key: "account",
				header: "使用用户",
				sortable: true,
				width: "200px",
				cell: (r) => (
					<div className="min-w-0">
						<p className="truncate font-bold">
							{r.user_display_name || r.account}
						</p>
						{r.user_display_name && r.user_display_name !== r.account && (
							<p className="truncate font-mono text-[11px] text-muted-foreground">
								{r.account}
								{r.user_remark ? ` · ${r.user_remark}` : ""}
							</p>
						)}
					</div>
				),
			},
			{
				key: "instances",
				header: "接入入口",
				width: "200px",
				cell: (r) => {
					const instances = r.instances ?? [];
					const shown = instances.slice(0, 2);
					const extra = instances.length - 2;
					return (
						<div className="flex flex-wrap items-center gap-1">
							{shown.map((inst) => (
								<Badge key={inst} tone="neutral">
									{inst}
								</Badge>
							))}
							{extra > 0 && (
								<span className="text-muted-foreground text-xs">+{extra}</span>
							)}
						</div>
					);
				},
			},
			{
				key: "active",
				header: "状态",
				sortable: true,
				width: "110px",
				sortValue: (r) => (r.active ? 1 : 0),
				cell: (r) => (
					<StatusBadge
						tone={r.active ? "success" : "neutral"}
						label={
							r.active
								? r.active_conns > 1
									? `在线 (${r.active_conns})`
									: "在线"
								: "离线"
						}
					/>
				),
			},
			{
				key: "connect_count",
				header: "连接次数",
				sortable: true,
				align: "right",
				width: "100px",
				cell: (r) => <span className="tabular-nums">{r.connect_count}</span>,
			},
			{
				key: "account_range_bytes",
				header: `账号流量 (${range})`,
				sortable: true,
				align: "right",
				width: "150px",
				cell: (r) => (
					<span className="font-medium tabular-nums">
						{formatBytes(r.account_range_bytes)}
					</span>
				),
			},
			{
				key: "last_seen_at",
				header: "最后活跃",
				sortable: true,
				align: "right",
				width: "130px",
				cell: (r) => (
					<span className="text-muted-foreground text-xs tabular-nums">
						{formatTimeAgo(r.last_seen_at)}
					</span>
				),
			},
		],
		[range],
	);

	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-7xl pb-12">
				<PageHeader
					title="流量统计与历史分析"
					description="由 NodePlane 内置 Go 采集器按分钟去重聚合写入 PostgreSQL，自动按保留周期清理。"
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<Tabs
								value={range}
								onValueChange={(v) => setRange(v as RangeValue)}
								variant="segment"
							>
								<TabsList aria-label="时间范围" wrapperClassName="w-auto">
									{RANGES.map((r) => (
										<TabsTrigger
											key={r.value}
											value={r.value}
											className="px-2.5 py-1 text-xs"
										>
											{r.label}
										</TabsTrigger>
									))}
								</TabsList>
							</Tabs>
							<Button
								variant="outline"
								size="sm"
								className="text-danger"
								onClick={() => setClearOpen(true)}
							>
								<Trash2 className="size-3.5" />
								清空历史
							</Button>
						</div>
					}
				/>

				<div className="flex flex-wrap items-center justify-between gap-2">
					<div
						role="tablist"
						aria-label="流量工作台视图"
						className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/60 p-1"
					>
						{(
							[
								{
									id: "overview",
									label: "流量总览",
									icon: <BarChart3 className="size-3.5" />,
								},
								{
									id: "actors",
									label: "按人画像",
									icon: <Users className="size-3.5" />,
								},
								{
									id: "live",
									label: "实时动态",
									icon: <Radio className="size-3.5" />,
								},
							] as const
						).map((t) => {
							const active = activeView === t.id;
							return (
								<button
									key={t.id}
									type="button"
									role="tab"
									aria-selected={active}
									onClick={() => setActiveView(t.id)}
									className={cn(
										"inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium text-xs transition-colors",
										active
											? "bg-background text-foreground shadow-xs"
											: "text-muted-foreground hover:text-foreground",
									)}
								>
									{t.icon}
									{t.label}
								</button>
							);
						})}
					</div>

				<div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<Card size="compact" className="gap-1.5 p-4">
						<span className="text-muted-foreground text-xs">区间下载总量</span>
						<div className="mt-1 flex items-center justify-between gap-2">
							<p className="flex items-center gap-1.5 font-semibold text-2xl tabular-nums">
								<ArrowDown className="size-4 text-primary" />
								{formatBytes(summary?.download_bytes ?? 0)}
							</p>
							{chartData.downloadSpark.length >= 2 && (
								<div className="w-16 shrink-0">
									<Sparkline
										data={chartData.downloadSpark}
										label="下载趋势"
										variant="area"
										color="var(--primary)"
										height={28}
										formatValue={formatBytes}
									/>
								</div>
							)}
						</div>
						<p className="text-muted-foreground text-xs">
							采样命中{" "}
							<NumberTicker value={summary?.conn_hits ?? 0} duration={0.5} /> 次
						</p>
					</Card>

					<Card size="compact" className="gap-1.5 p-4">
						<span className="text-muted-foreground text-xs">区间上传总量</span>
						<div className="mt-1 flex items-center justify-between gap-2">
							<p className="flex items-center gap-1.5 font-semibold text-2xl tabular-nums">
								<ArrowUp className="size-4 text-muted-foreground" />
								{formatBytes(summary?.upload_bytes ?? 0)}
							</p>
							{chartData.uploadSpark.length >= 2 && (
								<div className="w-16 shrink-0">
									<Sparkline
										data={chartData.uploadSpark}
										label="上传趋势"
										variant="area"
										color="#6366f1"
										height={28}
										formatValue={formatBytes}
									/>
								</div>
							)}
						</div>
						<p className="text-muted-foreground text-xs">
							独立域名{" "}
							<NumberTicker
								value={summary?.distinct_hosts ?? 0}
								duration={0.5}
							/>{" "}
							· 出站节点 {summary?.distinct_outbounds ?? 0}
						</p>
					</Card>

					<Card size="compact" className="gap-1.5 p-4">
						<span className="text-muted-foreground text-xs">
							Top 业务组 / 出站
						</span>
						{summary?.top_rule_group ? (
							<button
								type="button"
								title="点击按此业务组下钻筛选"
								onClick={() =>
									setFilters((prev) => ({
										...prev,
										RuleGroup:
											prev.RuleGroup === summary.top_rule_group
												? ""
												: summary.top_rule_group,
									}))
								}
								className="mt-1 inline-flex max-w-full items-center gap-1 truncate text-left font-semibold text-primary text-sm decoration-primary/40 underline-offset-4 hover:underline"
							>
								<span className="truncate">{summary.top_rule_group}</span>
							</button>
						) : (
							<p className="mt-1 truncate font-semibold text-sm">—</p>
						)}
						{summary?.top_outbound ? (
							<button
								type="button"
								title="点击按此主出站节点下钻筛选"
								onClick={() =>
									setFilters((prev) => ({
										...prev,
										Outbound:
											prev.Outbound === summary.top_outbound
												? ""
												: summary.top_outbound,
									}))
								}
								className="block max-w-full truncate text-left text-muted-foreground text-xs underline-offset-4 hover:text-primary hover:underline"
							>
								主出站：{summary.top_outbound}
							</button>
						) : (
							<p className="truncate text-muted-foreground text-xs">
								主出站：—
							</p>
						)}
					</Card>

					<Card size="compact" className="gap-1.5 p-4">
						<span className="text-muted-foreground text-xs">
							存储占用与保留
						</span>
						<p className="mt-1 font-semibold text-2xl tabular-nums">
							{(summary?.approx_table_mb ?? 0).toFixed(2)} MB
						</p>
						<p className="text-muted-foreground text-xs">
							保留策略：最近 {summary?.retention_days ?? 14} 天
						</p>
					</Card>
				</div>

				<Panel
					title="流量趋势（下载 / 上传）"
					description={`按 ${Math.max(1, Math.round((tsQuery.data?.bucket_seconds ?? 60) / 60))} 分钟桶聚合 · 鼠标悬停查看各时段明细`}
					className="mb-6"
				>
					{tsQuery.isLoading && points.length === 0 ? (
						<Skeleton className="h-64 w-full rounded-xl" />
					) : tsQuery.isError && points.length === 0 ? (
						<RequestError
							compact
							title="流量趋势加载失败"
							onRetry={() => void tsQuery.refetch()}
							retrying={tsQuery.isFetching}
						/>
					) : points.length === 0 ? (
						<EmptyState
							title={
								activeFilterEntries.length > 0
									? "当前筛选条件下暂无流量数据"
									: "当前时间窗口内暂无流量采样数据"
							}
							action={
								activeFilterEntries.length > 0 ? (
									<Button size="sm" variant="outline" onClick={resetAllFilters}>
										重置下钻筛选
									</Button>
								) : undefined
							}
						/>
					) : (
						<LineChart
							series={chartData.series}
							categories={chartData.categories}
							variant="area"
							status="ready"
							loadingLabel="加载流量时序..."
							label="流量趋势"
							formatValue={(v) => formatBytes(v)}
							formatTick={(v) => formatBytes(v)}
						/>
					)}
				</Panel>

				<div className="mb-6">
					<LiveActivityPanel onSelectActor={handleSelectActorFromLive} />
				</div>

				<div ref={actorSectionRef} className="mb-6">
					<ActorAnalyticsPanel
						range={range}
						selectedActor={selectedActor}
						onSelectActor={setSelectedActor}
						onEditDeviceAlias={(ip, site) => openAliasEditor(ip, site)}
					/>
				</div>

				<Panel
					title="流量多维排行分析"
					description="点击任意维度标签切换统计视角；「来源设备 IP」已自动同步路由器 DHCP 设备名；「公网来源 IP」展示内网设备与远程代理公网来源 IP 及使用用户关联。"
					actions={
						groupBy === "source_ip" ? (
							<Button
								size="sm"
								variant="outline"
								disabled={syncDHCPMut.isPending}
								onClick={() =>
									syncDHCPMut.mutate(undefined, {
										onSuccess: (res) =>
											toast.success(
												`已从路由器同步 ${res.total_synced} 条 DHCP 设备记录`,
											),
										onError: (err) =>
											toast.error(
												isApiError(err) ? err.message : "DHCP 同步失败",
											),
									})
								}
							>
								<RefreshCw
									className={
										syncDHCPMut.isPending ? "size-3.5 animate-spin" : "size-3.5"
									}
								/>
								同步 DHCP
							</Button>
						) : undefined
					}
				>
					<div className="space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<Tabs
								value={groupBy}
								onValueChange={(v) => setGroupBy(v as DimensionId)}
								variant="pill"
							>
								<TabsList aria-label="流量统计维度">
									{DIMENSIONS.map((d) => (
										<TabsTrigger key={d.id} value={d.id}>
											{d.label}
										</TabsTrigger>
									))}
								</TabsList>
							</Tabs>
						</div>

						{isProxyAccounts ? (
							<>
								{sourcesStatus.length > 0 && (
									<div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
										{sourcesStatus.map((s) => (
											<Badge
												key={s.source}
												tone={s.available ? "success" : "warning"}
											>
												{s.label}：
												{s.detail || (s.available ? "正常" : "不可用")}
											</Badge>
										))}
									</div>
								)}
								{proxyAccountsQuery.isError ? (
									<RequestError
										compact
										title="远程代理账号统计加载失败"
										onRetry={() => void proxyAccountsQuery.refetch()}
										retrying={proxyAccountsQuery.isFetching}
									/>
								) : (
									<Table
										data={accounts}
										columns={accountColumns}
										getRowId={(a) => `${a.source}:${a.instance}:${a.account}`}
										loading={proxyAccountsQuery.isLoading}
										height={460}
										rowHeight={56}
										emptyState={<EmptyState title="暂无远程代理账号统计数据" />}
									/>
								)}
							</>
						) : groupBy === "public_ips" ? (
							<>
								<div className="flex flex-wrap items-center gap-2">
									<Badge tone="success">
										在线公网 IP:{" "}
										{proxyClientIPsQuery.data?.online_public_ips ?? 0}
									</Badge>
									<Badge tone="info">
										活跃用户: {proxyClientIPsQuery.data?.active_users ?? 0}
									</Badge>
									<Button
										variant={publicOnly ? "default" : "outline"}
										size="sm"
										onClick={() => setPublicOnly((v) => !v)}
									>
										仅看公网 IP
									</Button>
								</div>
								{proxyClientIPsQuery.isError ? (
									<RequestError
										compact
										title="公网来源 IP 加载失败"
										onRetry={() => void proxyClientIPsQuery.refetch()}
										retrying={proxyClientIPsQuery.isFetching}
									/>
								) : (
									<Table
										data={clientIPRecords}
										columns={clientIPColumns}
										getRowId={(r) => `${r.source}:${r.account}:${r.client_ip}`}
										loading={proxyClientIPsQuery.isLoading}
										height={460}
										rowHeight={60}
										emptyState={<EmptyState title="暂无公网来源 IP 数据" />}
									/>
								)}
							</>
						) : breakdownQuery.isError ? (
							<RequestError
								compact
								title="流量排行加载失败"
								onRetry={() => void breakdownQuery.refetch()}
								retrying={breakdownQuery.isFetching}
							/>
						) : (
							<Table
								data={rows}
								columns={breakdownColumns}
								getRowId={(r) => r.label}
								loading={breakdownQuery.isLoading}
								height={460}
								rowHeight={groupBy === "source_ip" ? 64 : 48}
								emptyState={
									<EmptyState
										title={
											activeFilterEntries.length > 0
												? "当前筛选条件下暂无流量数据"
												: "当前时间窗口内暂无采集到的流量数据"
										}
										action={
											activeFilterEntries.length > 0 ? (
												<Button
													size="sm"
													variant="outline"
													onClick={resetAllFilters}
												>
													重置下钻筛选
												</Button>
											) : undefined
										}
									/>
								}
							/>
						)}
					</div>
				</Panel>

				<DeviceAliasDrawer
					open={aliasOpen}
					onOpenChange={setAliasOpen}
					target={aliasTarget}
				/>

				<ConfirmDialog
					open={clearOpen}
					onOpenChange={setClearOpen}
					title="清空全部历史流量记录？"
					description="将删除 PostgreSQL 中保存的所有分钟级聚合流量数据（不可恢复）。"
					confirmLabel="确认清空"
					pending={clearMut.isPending}
					onConfirm={() =>
						clearMut.mutate(undefined, {
							onSuccess: () => {
								toast.success("历史流量记录已清空");
								setClearOpen(false);
							},
							onError: (err) =>
								toast.error(isApiError(err) ? err.message : "清空失败"),
						})
					}
				/>
			</Page>
		</div>
	);
}
