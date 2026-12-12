import { createFileRoute } from "@tanstack/react-router";
import {
	Activity,
	ArrowDown,
	ArrowUp,
	BarChart3,
	Database,
	Filter,
	Globe,
	Pencil,
	Radio,
	RefreshCw,
	Router,
	Trash2,
	Users,
	X,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { LineChart } from "@/components/charts/line-chart";
import { ActorAnalyticsPanel } from "@/components/gateway/actor-analytics-panel";
import {
	DeviceAliasDrawer,
	type DeviceAliasTarget,
} from "@/components/gateway/device-alias-drawer";
import { LiveActivityPanel } from "@/components/gateway/live-activity-panel";
import {
	IconButton,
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
import {
	DEFAULT_TIME_RANGE_PRESETS,
	TrafficDateRangePicker,
} from "@/components/ui/date-range-picker";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { formatBytes } from "@/lib/format";
import { usePageCommands } from "@/lib/shortcuts";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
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

type WorkspaceView = "overview" | "actors" | "live";
type RouteFilter = "" | "domestic" | "mihomo_direct" | "overseas";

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

function formatBucketLabel(
	iso: string,
	longRange: boolean,
	dayBucket = false,
) {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	if (dayBucket) {
		return d.toLocaleDateString("zh-CN", {
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		});
	}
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
function RouteSplitBar({
	domesticBytes,
	mihomoDirectBytes,
	overseasBytes,
	totalBytes,
	label,
}: {
	domesticBytes: number;
	mihomoDirectBytes: number;
	overseasBytes: number;
	totalBytes: number;
	label: string;
}) {
	const sum = domesticBytes + mihomoDirectBytes + overseasBytes;
	if (sum <= 0 && totalBytes <= 0) {
		return <span className="text-muted-foreground text-xs">—</span>;
	}
	const domPct = sum > 0 ? Math.round((domesticBytes / sum) * 100) : 0;
	const mihomoDirectPct =
		sum > 0 ? Math.round((mihomoDirectBytes / sum) * 100) : 0;
	const overPct = sum > 0 ? Math.max(0, 100 - domPct - mihomoDirectPct) : 0;

	return (
		<div className="space-y-1">
			<div
				title={label}
				className="flex h-2 w-full overflow-hidden rounded-full bg-muted"
			>
				{domPct > 0 && (
					<div
						className="h-full bg-teal-500"
						style={{ width: `${domPct}%` }}
						title={`国内 · ROS 直连: ${formatBytes(domesticBytes)}`}
					/>
				)}
				{mihomoDirectPct > 0 && (
					<div
						className="h-full bg-amber-500"
						style={{ width: `${mihomoDirectPct}%` }}
						title={`Mihomo 直连: ${formatBytes(mihomoDirectBytes)}`}
					/>
				)}
				{overPct > 0 && (
					<div
						className="h-full bg-indigo-500"
						style={{ width: `${overPct}%` }}
						title={`Mihomo 国外: ${formatBytes(overseasBytes)}`}
					/>
				)}
			</div>
			<div className="flex flex-wrap items-center justify-between gap-x-1.5 text-[10px] text-muted-foreground tabular-nums">
				<span className="text-teal-700 dark:text-teal-400">
					ROS {domesticBytes > 0 ? formatBytes(domesticBytes) : "0"}
				</span>
				{mihomoDirectBytes > 0 && (
					<span className="text-amber-700 dark:text-amber-400">
						直 {formatBytes(mihomoDirectBytes)}
					</span>
				)}
				<span className="text-indigo-700 dark:text-indigo-400">
					外 {overseasBytes > 0 ? formatBytes(overseasBytes) : "0"}
				</span>
			</div>
		</div>
	);
}

function TrafficPage() {
	const [activeView, setActiveView] = useState<WorkspaceView>("overview");
	const [range, setRange] = useState<string>("24h");
	const [routeFilter, setRouteFilter] = useState<RouteFilter>("");
	const [seriesMode, setSeriesMode] = useState<"route" | "direction">("route");
	const [groupBy, setGroupBy] = useState<DimensionId>("source_ip");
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

	const handleSelectActorFromLive = useCallback((kind: string, key: string) => {
		setSelectedActor({ kind, key });
		setActiveView("actors");
	}, []);

	const rangeShortLabel = useMemo(() => {
		const hit = DEFAULT_TIME_RANGE_PRESETS.find((r) => r.value === range);
		if (hit) return hit.shortLabel ?? hit.label;
		return range.startsWith("custom:") ? "自定义" : range;
	}, [range]);

	const rangeParams: gateway.TrafficRangeParams = {
		Range: range,
		Route: routeFilter,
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
		activeView === "overview" && !isSpecialView,
	);
	const devicesQuery = useGatewayDevices(
		activeView === "overview" && groupBy === "source_ip",
	);
	const syncDHCPMut = useSyncDHCPDevices();
	const proxyAccountsQuery = useGatewayProxyAccounts(
		{ Range: range, Source: "hysteria2" },
		activeView === "overview" && isProxyAccounts,
	);
	const proxyClientIPsQuery = useGatewayProxyClientIPs(
		{ Range: range, PublicOnly: publicOnly },
		activeView === "overview" && groupBy === "public_ips",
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

	const domesticBytes = summary?.domestic_bytes ?? 0;
	const mihomoDirectBytes = summary?.mihomo_direct_bytes ?? 0;
	const overseasBytes = summary?.overseas_bytes ?? 0;
	const totalTrafficBytes =
		(summary?.download_bytes ?? 0) + (summary?.upload_bytes ?? 0);
	const routeSum = domesticBytes + mihomoDirectBytes + overseasBytes;
	const domSharePct =
		routeSum > 0 ? Math.round((domesticBytes / routeSum) * 100) : 0;
	const mihomoDirectSharePct =
		routeSum > 0 ? Math.round((mihomoDirectBytes / routeSum) * 100) : 0;
	const overSharePct =
		routeSum > 0 ? Math.max(0, 100 - domSharePct - mihomoDirectSharePct) : 0;

	const maxAccountTotal = Math.max(
		1,
		...accounts.map((a) => a.range_total_bytes || a.cumulative_total_bytes),
	);

	const openAliasEditor = useCallback(
		(ip: string, rowSite?: string) => {
			const known = deviceMap.get(ip);
			setAliasTarget({
				ip,
				customName: known?.custom_name ?? "",
				dhcpHostname: known?.dhcp_hostname ?? "",
				routerComment: known?.router_comment ?? "",
				site: known?.site ?? rowSite ?? "",
			});
			setAliasOpen(true);
		},
		[deviceMap],
	);

	const applyDrilldown = useCallback(
		(label: string) => {
			if (!label || label === "(empty)") return;
			setFilters((prev) => {
				switch (groupBy) {
					case "outbound":
						return { ...prev, Outbound: prev.Outbound === label ? "" : label };
					case "rule_group":
						return {
							...prev,
							RuleGroup: prev.RuleGroup === label ? "" : label,
						};
					case "host":
						return { ...prev, Host: prev.Host === label ? "" : label };
					case "source_ip":
						return { ...prev, SourceIP: prev.SourceIP === label ? "" : label };
					case "process":
						return { ...prev, Process: prev.Process === label ? "" : label };
					case "proxy_accounts":
					case "public_ips":
						return prev;
				}
			});
		},
		[groupBy],
	);

	const activeFilterEntries = [
		[
			"Route",
			"流量路线",
			routeFilter === "domestic"
				? "国内 · ROS 直连"
				: routeFilter === "mihomo_direct"
					? "Mihomo 直连"
					: routeFilter === "overseas"
						? "Mihomo 国外"
						: "",
		],
		["SourceIP", "来源 IP", filters.SourceIP],
		["Host", "域名", filters.Host],
		["Outbound", "出站节点", filters.Outbound],
		["RuleGroup", "业务组", filters.RuleGroup],
		["Process", "进程", filters.Process],
	].filter(([, , val]) => Boolean(val)) as Array<
		[keyof typeof filters | "Route", string, string]
	>;

	const resetAllFilters = useCallback(() => {
		setRouteFilter("");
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
					id: "traffic:view-overview",
					label: "切换视图：流量总览",
					keywords: ["overview", "总览", "traffic"],
					run: () => setActiveView("overview"),
				},
				{
					id: "traffic:view-actors",
					label: "切换视图：按人画像工作台",
					keywords: ["actors", "按人", "画像"],
					run: () => setActiveView("actors"),
				},
				{
					id: "traffic:view-live",
					label: "切换视图：实时动态",
					keywords: ["live", "实时"],
					run: () => setActiveView("live"),
				},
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
		const bucketSecs = tsQuery.data?.bucket_seconds ?? 900;
		const dayBucket = bucketSecs >= 86400;
		const longRange =
			dayBucket || (range !== "1h" && range !== "6h" && range !== "24h");
		const seen = new Map<string, number>();
		const categories = points.map((p) => {
			const base = formatBucketLabel(p.timestamp, longRange, dayBucket);
			const cnt = seen.get(base) ?? 0;
			seen.set(base, cnt + 1);
			return cnt === 0 ? base : `${base} (${cnt + 1})`;
		});
		const downloadValues = points.map((p) => p.download_bytes);
		const uploadValues = points.map((p) => p.upload_bytes);
		const domesticValues = points.map((p) => p.domestic_bytes ?? 0);
		const mihomoDirectValues = points.map((p) => p.mihomo_direct_bytes ?? 0);
		const overseasValues = points.map((p) => p.overseas_bytes ?? 0);
		return {
			categories,
			series:
				seriesMode === "route"
					? [
							{
								id: "domestic",
								name: "国内直连 · ROS",
								color: "#14b8a6",
								values: domesticValues,
							},
							{
								id: "mihomo_direct",
								name: "Mihomo 直连",
								color: "#f59e0b",
								values: mihomoDirectValues,
							},
							{
								id: "overseas",
								name: "Mihomo 国外",
								color: "#6366f1",
								values: overseasValues,
							},
						]
					: [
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
		};
	}, [points, range, seriesMode, tsQuery.data?.bucket_seconds]);

	const breakdownColumns = useMemo<TableColumn<gateway.TrafficBreakdownRow>[]>(
		() => [
			{
				key: "label",
				header: groupBy === "source_ip" ? "设备与来源 IP" : "名称",
				sortable: true,
				width: groupBy === "source_ip" ? "300px" : "250px",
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
							<div className="flex shrink-0 items-center gap-1">
								<Button
									size="sm"
									variant="ghost"
									className="h-6 px-1.5 text-[11px] text-primary"
									onClick={(e) => {
										e.stopPropagation();
										setSelectedActor({ kind: "lan_device", key: r.label });
										setActiveView("actors");
									}}
								>
									画像
								</Button>
								<IconButton
									label={`编辑 ${r.label} 备注`}
									icon={<Pencil className="size-3.5" />}
									onClick={(e) => {
										e.stopPropagation();
										openAliasEditor(r.label, site);
									}}
								/>
							</div>
						</div>
					);
				},
			},
			{
				key: "share",
				header: "国内 · 国外分布",
				width: "210px",
				cell: (r) => (
					<RouteSplitBar
						domesticBytes={r.domestic_bytes ?? 0}
						mihomoDirectBytes={r.mihomo_direct_bytes ?? 0}
						overseasBytes={r.overseas_bytes ?? 0}
						totalBytes={r.total_bytes}
						label={`${r.label} 路线占比`}
					/>
				),
			},
			{
				key: "download_bytes",
				header: "下载",
				sortable: true,
				align: "right",
				width: "110px",
				cell: (r) => (
					<span className="tabular-nums">{formatBytes(r.download_bytes)}</span>
				),
			},
			{
				key: "upload_bytes",
				header: "上传",
				sortable: true,
				align: "right",
				width: "110px",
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
				width: "120px",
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
		[applyDrilldown, deviceMap, groupBy, openAliasEditor],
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
					return (
						<div className="h-2 w-full overflow-hidden rounded-full bg-muted">
							<div
								className="h-full rounded-full bg-indigo-500"
								style={{ width: `${pct}%` }}
							/>
						</div>
					);
				},
			},
			{
				key: "range_download_bytes",
				header: `区间下载 (${rangeShortLabel})`,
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
				header: `区间上传 (${rangeShortLabel})`,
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
		[maxAccountTotal, rangeShortLabel],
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
				header: `账号流量 (${rangeShortLabel})`,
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
		[rangeShortLabel],
	);

	return (
		<div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
			{/* Pinned Top Bar: Title, Range Control, Workspace Tabs, Route Ratio Pill */}
			<div className="shrink-0 border-border/70 border-b bg-background/95 px-4 pt-3.5 pb-2.5 sm:px-6">
				<PageHeader
					className="mb-2.5"
					title="流量统计与访问画像"
					description="RouterOS IPFIX（贵阳 · 遵义）统计国内直连流量，Mihomo 统计国外代理流量。"
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<TrafficDateRangePicker value={range} onChange={setRange} />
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

					{/* Inline Domestic vs Mihomo Direct vs Mihomo Overseas split indicator */}
					{routeSum > 0 && (
						<div className="hidden items-center gap-2 rounded-full border border-border/80 bg-card/60 px-3 py-1 text-[11px] tabular-nums md:inline-flex">
							<span className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400">
								<span className="size-1.5 rounded-full bg-teal-500" />
								ROS 直连 {formatBytes(domesticBytes)} ({domSharePct}%)
							</span>
							<span className="text-muted-foreground/50">/</span>
							<span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
								<span className="size-1.5 rounded-full bg-amber-500" />
								Mihomo 直连 {formatBytes(mihomoDirectBytes)} ({mihomoDirectSharePct}%)
							</span>
							<span className="text-muted-foreground/50">/</span>
							<span className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-400">
								<span className="size-1.5 rounded-full bg-indigo-500" />
								Mihomo 国外 {formatBytes(overseasBytes)} ({overSharePct}%)
							</span>
						</div>
					)}
				</div>
			</div>

			{/* View 1: Overview — single vertical scroll container */}
			{activeView === "overview" && (
				<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
					<div className="mx-auto max-w-7xl space-y-5 px-4 py-5 pb-10 sm:px-6">
						{activeFilterEntries.length > 0 && (
							<Alert variant="info">
								<AlertIcon>
									<Filter className="size-4" />
								</AlertIcon>
								<AlertContent>
									<AlertTitle>当前下钻筛选</AlertTitle>
									<AlertDescription className="mt-1.5 flex flex-wrap items-center gap-2">
										{activeFilterEntries.map(([key, label, val]) => (
											<Badge key={key} tone="info" className="gap-1">
												{label}: {val}
												<button
													type="button"
													aria-label={`移除 ${label} 筛选`}
													onClick={() => {
														if (key === "Route") {
															setRouteFilter("");
														} else {
															setFilters((prev) => ({ ...prev, [key]: "" }));
														}
													}}
													className="ml-1 rounded hover:bg-muted"
												>
													<X className="size-3" />
												</button>
											</Badge>
										))}
									</AlertDescription>
									<AlertAction>
										<Button
											size="sm"
											variant="outline"
											onClick={resetAllFilters}
										>
											重置筛选
										</Button>
									</AlertAction>
								</AlertContent>
							</Alert>
						)}

						{/* 5 KPI cards highlighting ROS Direct vs Mihomo Direct vs Mihomo Overseas */}
						<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
							<Card size="compact" className="gap-1.5 p-4">
								<div className="flex items-center justify-between text-muted-foreground text-xs">
									<span>区间总流量</span>
									<Activity className="size-3.5" aria-hidden="true" />
								</div>
								<p className="mt-0.5 font-semibold text-2xl tabular-nums">
									{formatBytes(totalTrafficBytes)}
								</p>
								{routeSum > 0 ? (
									<div className="space-y-1">
										<div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
											{domSharePct > 0 && (
												<div
													className="h-full bg-teal-500"
													style={{ width: `${domSharePct}%` }}
												/>
											)}
											{mihomoDirectSharePct > 0 && (
												<div
													className="h-full bg-amber-500"
													style={{ width: `${mihomoDirectSharePct}%` }}
												/>
											)}
											{overSharePct > 0 && (
												<div
													className="h-full bg-indigo-500"
													style={{ width: `${overSharePct}%` }}
												/>
											)}
										</div>
										<p className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
											<span className="inline-flex items-center gap-1">
												<ArrowDown className="size-3 text-primary" />
												{formatBytes(summary?.download_bytes ?? 0)}
											</span>
											<span className="inline-flex items-center gap-1">
												<ArrowUp className="size-3" />
												{formatBytes(summary?.upload_bytes ?? 0)}
											</span>
										</p>
									</div>
								) : (
									<p className="text-muted-foreground text-xs">
										采样命中{" "}
										<NumberTicker
											value={summary?.conn_hits ?? 0}
											duration={0.5}
										/>{" "}
										次
									</p>
								)}
							</Card>

							<button
								type="button"
								aria-pressed={routeFilter === "domestic"}
								onClick={() =>
									setRouteFilter((prev) =>
										prev === "domestic" ? "" : "domestic",
									)
								}
								className={cn(
									"flex flex-col gap-1.5 rounded-2xl border bg-background p-4 text-left transition-colors",
									routeFilter === "domestic"
										? "border-teal-500/50 bg-teal-500/[0.06] ring-1 ring-teal-500/20"
										: "border-border hover:border-teal-500/35",
								)}
							>
								<div className="flex w-full items-center justify-between text-xs">
									<span className="inline-flex items-center gap-1.5 font-medium text-teal-700 dark:text-teal-400">
										<span className="size-2 rounded-full bg-teal-500" />
										国内流量 · ROS 直连
									</span>
									<Router
										className="size-3.5 text-teal-600/80 dark:text-teal-400/80"
										aria-hidden="true"
									/>
								</div>
								<p className="mt-0.5 font-semibold text-2xl tabular-nums">
									{formatBytes(domesticBytes)}
								</p>
								<p className="text-muted-foreground text-xs tabular-nums">
									↓ {formatBytes(summary?.domestic_download_bytes ?? 0)} · ↑{" "}
									{formatBytes(summary?.domestic_upload_bytes ?? 0)}
									{routeSum > 0 ? ` (${domSharePct}%)` : ""}
								</p>
							</button>

							<button
								type="button"
								aria-pressed={routeFilter === "mihomo_direct"}
								onClick={() =>
									setRouteFilter((prev) =>
										prev === "mihomo_direct" ? "" : "mihomo_direct",
									)
								}
								className={cn(
									"flex flex-col gap-1.5 rounded-2xl border bg-background p-4 text-left transition-colors",
									routeFilter === "mihomo_direct"
										? "border-amber-500/50 bg-amber-500/[0.06] ring-1 ring-amber-500/20"
										: "border-border hover:border-amber-500/35",
								)}
							>
								<div className="flex w-full items-center justify-between text-xs">
									<span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
										<span className="size-2 rounded-full bg-amber-500" />
										Mihomo 直连
									</span>
									<Router
										className="size-3.5 text-amber-600/80 dark:text-amber-400/80"
										aria-hidden="true"
									/>
								</div>
								<p className="mt-0.5 font-semibold text-2xl tabular-nums">
									{formatBytes(mihomoDirectBytes)}
								</p>
								<p className="text-muted-foreground text-xs tabular-nums">
									↓ {formatBytes(summary?.mihomo_direct_download_bytes ?? 0)} · ↑{" "}
									{formatBytes(summary?.mihomo_direct_upload_bytes ?? 0)}
									{routeSum > 0 ? ` (${mihomoDirectSharePct}%)` : ""}
								</p>
							</button>

							<button
								type="button"
								aria-pressed={routeFilter === "overseas"}
								onClick={() =>
									setRouteFilter((prev) =>
										prev === "overseas" ? "" : "overseas",
									)
								}
								className={cn(
									"flex flex-col gap-1.5 rounded-2xl border bg-background p-4 text-left transition-colors",
									routeFilter === "overseas"
										? "border-indigo-500/50 bg-indigo-500/[0.06] ring-1 ring-indigo-500/20"
										: "border-border hover:border-indigo-500/35",
								)}
							>
								<div className="flex w-full items-center justify-between text-xs">
									<span className="inline-flex items-center gap-1.5 font-medium text-indigo-700 dark:text-indigo-400">
										<span className="size-2 rounded-full bg-indigo-500" />
										Mihomo 国外
									</span>
									<Globe
										className="size-3.5 text-indigo-600/80 dark:text-indigo-400/80"
										aria-hidden="true"
									/>
								</div>
								<p className="mt-0.5 font-semibold text-2xl tabular-nums">
									{formatBytes(overseasBytes)}
								</p>
								<p className="text-muted-foreground text-xs tabular-nums">
									↓ {formatBytes(summary?.overseas_download_bytes ?? 0)} · ↑{" "}
									{formatBytes(summary?.overseas_upload_bytes ?? 0)}
									{routeSum > 0 ? ` (${overSharePct}%)` : ""}
								</p>
							</button>

							<Card size="compact" className="gap-1.5 p-4">
								<div className="flex items-center justify-between text-muted-foreground text-xs">
									<span>主策略与存储</span>
									<Database className="size-3.5" aria-hidden="true" />
								</div>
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
										className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-left font-semibold text-primary text-sm decoration-primary/40 underline-offset-4 hover:underline"
									>
										<span className="truncate">{summary.top_rule_group}</span>
									</button>
								) : (
									<p className="mt-0.5 truncate font-semibold text-sm">
										独立域名 {summary?.distinct_hosts ?? 0}
									</p>
								)}
								<p className="truncate text-muted-foreground text-xs tabular-nums">
									{summary?.top_outbound
										? `出站 ${summary.top_outbound} · `
										: ""}
									{(summary?.approx_table_mb ?? 0).toFixed(1)} MB /{" "}
									{(summary?.retention_days ?? 0) === 0
										? "永久保存"
										: `${summary?.retention_days} 天`}
								</p>
							</Card>
						</div>

						{/* Trend Chart Panel */}
						<Panel
							title={
								seriesMode === "route"
									? "流量趋势（国内 ROS 直连 / Mihomo 直连 / Mihomo 国外）"
									: "流量趋势（下载 / 上传）"
							}
							description={`按 ${Math.max(1, Math.round((tsQuery.data?.bucket_seconds ?? 60) / 60))} 分钟桶聚合 · 鼠标悬停查看各时段明细`}
							actions={
								<Tabs
									value={seriesMode}
									onValueChange={(v) =>
										setSeriesMode(v as "route" | "direction")
									}
									variant="segment"
								>
									<TabsList aria-label="趋势视角" wrapperClassName="w-auto">
										<TabsTrigger value="route" className="px-2.5 py-1 text-xs">
											国内 / 国外
										</TabsTrigger>
										<TabsTrigger
											value="direction"
											className="px-2.5 py-1 text-xs"
										>
											下载 / 上传
										</TabsTrigger>
									</TabsList>
								</Tabs>
							}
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

						{/* Multi-dimensional Breakdown */}
						<Panel
							title="流量多维排行分析"
							description="按「来源设备 IP」或「目标域名」可同时合并统计 ROS 国内直连与 Mihomo 国外流量；点击设备右侧「画像」直达按人分析。"
							actions={
								<div className="flex flex-wrap items-center gap-2">
									{(groupBy === "source_ip" || groupBy === "host") && (
										<Tabs
											value={routeFilter || "all"}
											onValueChange={(v) =>
												setRouteFilter(
													v === "all" ? "" : (v as "domestic" | "overseas"),
												)
											}
											variant="segment"
										>
											<TabsList aria-label="路线筛选" wrapperClassName="w-auto">
												<TabsTrigger
													value="all"
													className="px-2.5 py-1 text-xs"
												>
													全部路线
												</TabsTrigger>
												<TabsTrigger
													value="domestic"
													className="px-2.5 py-1 text-xs"
												>
													国内 · ROS
												</TabsTrigger>
												<TabsTrigger
													value="mihomo_direct"
													className="px-2.5 py-1 text-xs"
												>
													Mihomo 直连
												</TabsTrigger>
												<TabsTrigger
													value="overseas"
													className="px-2.5 py-1 text-xs"
												>
													Mihomo 国外
												</TabsTrigger>
											</TabsList>
										</Tabs>
									)}
									{groupBy === "source_ip" && (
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
													syncDHCPMut.isPending
														? "size-3.5 animate-spin"
														: "size-3.5"
												}
											/>
											同步 DHCP
										</Button>
									)}
								</div>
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
												getRowId={(a) =>
													`${a.source}:${a.instance}:${a.account}`
												}
												loading={proxyAccountsQuery.isLoading}
												height={440}
												rowHeight={56}
												emptyState={
													<EmptyState title="暂无远程代理账号统计数据" />
												}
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
												getRowId={(r) =>
													`${r.source}:${r.account}:${r.client_ip}`
												}
												loading={proxyClientIPsQuery.isLoading}
												height={440}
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
										height={440}
										rowHeight={groupBy === "source_ip" ? 64 : 52}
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
					</div>
				</div>
			)}

			{/* View 2: Full-height Actor Workbench — ZERO outer page scrollbar! */}
			{activeView === "actors" && (
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:p-5">
					<ActorAnalyticsPanel
						className="min-h-0 flex-1"
						range={range}
						selectedActor={selectedActor}
						onSelectActor={setSelectedActor}
						onEditDeviceAlias={(ip, site) => openAliasEditor(ip, site)}
					/>
				</div>
			)}

			{/* View 3: Live Activity — full-height table workbench */}
			{activeView === "live" && (
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:p-5">
					<LiveActivityPanel
						className="min-h-0 flex-1"
						onSelectActor={handleSelectActorFromLive}
					/>
				</div>
			)}

			<DeviceAliasDrawer
				open={aliasOpen}
				onOpenChange={setAliasOpen}
				target={aliasTarget}
			/>

			<ConfirmDialog
				open={clearOpen}
				onOpenChange={setClearOpen}
				title="清空全部历史流量记录？"
				description="将删除 PostgreSQL 中保存的所有分钟级聚合流量数据（包括国外 Mihomo 与国内 ROS 流量，不可恢复）。"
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
		</div>
	);
}
