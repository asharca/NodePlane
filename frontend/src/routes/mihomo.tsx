import { createFileRoute, Link } from "@tanstack/react-router";
import {
	AlertTriangle,
	ArrowDown,
	ArrowUp,
	CheckCircle2,
	Gauge,
	Lock,
	RefreshCw,
	Search,
	ShieldAlert,
	ShieldCheck,
	Trash2,
	X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Card } from "@/components/asharca/card";
import { Page, PageHeader } from "@/components/asharca/page";
import { CopyButton } from "@/components/copy-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { formatBytes, formatRateBps, formatSpeed } from "@/lib/format";
import {
	useAPIKey,
	useCloseAllGatewayConnections,
	useCloseGatewayConnection,
	useGatewayConnections,
	useGatewayProviders,
	useGatewayProxies,
	useGatewayRules,
	useGatewayStatus,
	useGatewaySyncLogs,
	useRefreshGatewayProviders,
	useSelectGatewayProxy,
	useTestGatewayProxyDelay,
} from "@/queries";

export const Route = createFileRoute("/mihomo")({
	component: MihomoPage,
});

type TabId = "proxies" | "providers" | "connections" | "rules";

const EXPORT_PRESETS = [
	{
		name: "Pool-Relay（住宅前置 / 高稳中转 Top 8）",
		params:
			"target=clash&sort=score&max_latency=800&min_speed=2048&exclude_subs=CF&top=8&fallback_top=6",
	},
	{
		name: "Pool-AI（GPT / Gemini 洁净节点 Top 8）",
		params:
			"target=clash&sort=score&platforms=openai,gemini&max_latency=1500&min_speed=1024&exclude_subs=CF&top=8&fallback_top=5",
	},
	{
		name: "Pool-Fast（高速流媒体 / 下载 Top 8）",
		params:
			"target=clash&sort=speed_desc&min_speed=3072&exclude_subs=CF&top=8&fallback_top=5",
	},
	{
		name: "Pool-General（日常通用 Top 10）",
		params:
			"target=clash&sort=score&max_latency=1200&exclude_subs=CF&top=10&fallback_top=8",
	},
];

function delayTone(delay: number, alive: boolean) {
	if (!alive) return "danger" as const;
	if (delay <= 0) return "neutral" as const;
	if (delay < 250) return "success" as const;
	if (delay < 600) return "warning" as const;
	return "danger" as const;
}

function MihomoPage() {
	const [tab, setTab] = useState<TabId>("proxies");
	const [proxySearch, setProxySearch] = useState("");
	const [connSearch, setConnSearch] = useState("");
	const [ruleSearch, setRuleSearch] = useState("");
	const [closeAllOpen, setCloseAllOpen] = useState(false);

	const statusQuery = useGatewayStatus(4000);
	const proxiesQuery = useGatewayProxies();
	const providersQuery = useGatewayProviders();
	const syncLogsQuery = useGatewaySyncLogs(20);
	const connectionsQuery = useGatewayConnections(tab === "connections");
	const rulesQuery = useGatewayRules(tab === "rules");
	const apiKeyQuery = useAPIKey();

	const selectMut = useSelectGatewayProxy();
	const delayMut = useTestGatewayProxyDelay();
	const refreshMut = useRefreshGatewayProviders();
	const closeConnMut = useCloseGatewayConnection();
	const closeAllMut = useCloseAllGatewayConnections();

	const status = statusQuery.data;
	const audit = proxiesQuery.data?.claude_audit ?? status?.claude_audit;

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

	const filteredConnections = useMemo(() => {
		const list = connectionsQuery.data?.connections ?? [];
		const q = connSearch.trim().toLowerCase();
		if (!q) return list;
		return list.filter(
			(c) =>
				c.host.toLowerCase().includes(q) ||
				c.dest_ip.toLowerCase().includes(q) ||
				c.source_ip.toLowerCase().includes(q) ||
				c.outbound.toLowerCase().includes(q) ||
				c.rule_group.toLowerCase().includes(q) ||
				c.process.toLowerCase().includes(q),
		);
	}, [connectionsQuery.data, connSearch]);

	const filteredRules = useMemo(() => {
		const list = rulesQuery.data?.rules ?? [];
		const q = ruleSearch.trim().toLowerCase();
		if (!q) return list.slice(0, 200);
		return list
			.filter(
				(r) =>
					r.payload.toLowerCase().includes(q) ||
					r.proxy.toLowerCase().includes(q) ||
					r.type.toLowerCase().includes(q),
			)
			.slice(0, 200);
	}, [rulesQuery.data, ruleSearch]);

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

	const apiKey = apiKeyQuery.data?.api_key ?? "";
	const origin = typeof window !== "undefined" ? window.location.origin : "";

	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-7xl pb-12">
				<PageHeader
					title="Mihomo 控制与调度台"
					description="实时策略组切换、测速结果一键下发刷新，以及 Claude 住宅双向隔离审计。"
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<Link
								to="/settings/gateway"
								className="inline-flex h-9 items-center rounded-lg border border-border bg-background px-3 text-xs font-medium hover:bg-muted"
							>
								网关配置
							</Link>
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

				{/* Top status strip */}
				<div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<Card className="p-4">
						<div className="flex items-center justify-between">
							<span className="text-xs text-muted-foreground">Mihomo 状态</span>
							<Badge tone={status?.mihomo_reachable ? "success" : "danger"}>
								{status?.mihomo_reachable ? "已连接" : "不可达"}
							</Badge>
						</div>
						<p className="mt-2 truncate text-sm font-semibold">
							{status?.mihomo_version || status?.mihomo_error || "检测中..."}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							采集器：{status?.collector.connected ? "WS 在线" : "离线"}
						</p>
					</Card>

					<Card className="p-4">
						<span className="text-xs text-muted-foreground">实时速率 & 活跃连接</span>
						<div className="mt-2 flex items-center gap-3 text-sm font-semibold tabular-nums">
							<span className="inline-flex items-center gap-1 text-primary">
								<ArrowDown className="size-3.5" />
								{formatRateBps(status?.collector.down_speed_bps ?? 0)}
							</span>
							<span className="inline-flex items-center gap-1 text-muted-foreground">
								<ArrowUp className="size-3.5" />
								{formatRateBps(status?.collector.up_speed_bps ?? 0)}
							</span>
						</div>
						<p className="mt-1 text-xs text-muted-foreground tabular-nums">
							活跃连接：{status?.collector.active_conns ?? 0} · 累计下载{" "}
							{formatBytes(status?.collector.download_total ?? 0)}
						</p>
					</Card>

					<Card className="p-4">
						<div className="flex items-center justify-between">
							<span className="text-xs text-muted-foreground">
								Claude 住宅双向隔离
							</span>
							{audit?.compliant ? (
								<Badge tone="success">
									<ShieldCheck className="size-3" />
									合规锁定
								</Badge>
							) : (
								<Badge tone="danger">
									<ShieldAlert className="size-3" />
									存在越界
								</Badge>
							)}
						</div>
						<p className="mt-2 truncate text-sm font-semibold">
							Claude → {audit?.claude_exit || "未找到"}
						</p>
						<p className="mt-1 truncate text-xs text-muted-foreground">
							住宅前置：{audit?.relay_group_now || "—"}
						</p>
					</Card>

					<Card className="p-4">
						<div className="flex items-center justify-between">
							<span className="text-xs text-muted-foreground">最近下发同步</span>
							{status?.last_sync && (
								<Badge
									tone={
										status.last_sync.status === "succeeded"
											? "success"
											: status.last_sync.status === "partial"
												? "warning"
												: "danger"
									}
								>
									{status.last_sync.trigger_type} · {status.last_sync.status}
								</Badge>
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
					<div
						role="alert"
						className="mb-6 rounded-2xl border border-danger-line bg-danger-muted p-4 text-sm text-danger"
					>
						<div className="flex items-center gap-2 font-semibold">
							<AlertTriangle className="size-4 shrink-0" />
							Claude 住宅隔离审计异常（请检查 Mihomo 配置与策略组）
						</div>
						<ul className="mt-2 list-inside list-disc space-y-1 text-xs">
							{audit.issues.map((issue) => (
								<li key={issue}>{issue}</li>
							))}
						</ul>
					</div>
				)}

				{/* Tab selector */}
				<div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
					<div className="flex flex-wrap gap-1.5">
						{(
							[
								["proxies", "代理组与切换"],
								["providers", "订阅池与同步"],
								["connections", "实时连接"],
								["rules", "分流规则"],
							] as const
						).map(([id, label]) => (
							<Button
								key={id}
								size="sm"
								variant={tab === id ? "default" : "ghost"}
								onClick={() => setTab(id)}
							>
								{label}
							</Button>
						))}
					</div>
				</div>

				{tab === "proxies" && (
					<div className="space-y-4">
						<div className="flex flex-wrap items-center gap-3">
							<div className="relative min-w-[240px] flex-1 max-w-sm">
								<Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
								<Input
									value={proxySearch}
									onChange={(e) => setProxySearch(e.target.value)}
									placeholder="搜索策略组或节点名称..."
									className="pl-9"
								/>
							</div>
							<Button
								variant="outline"
								size="sm"
								onClick={() => void proxiesQuery.refetch()}
								loading={proxiesQuery.isFetching}
							>
								<RefreshCw className="size-3.5" />
								刷新状态
							</Button>
						</div>

						{proxiesQuery.isLoading ? (
							<div className="grid gap-4 md:grid-cols-2">
								{[0, 1, 2, 3].map((k) => (
									<Skeleton key={k} className="h-48 rounded-2xl" />
								))}
							</div>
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
					</div>
				)}

				{tab === "providers" && (
					<div className="space-y-6">
						<Card className="p-5">
							<div className="mb-4 flex items-center justify-between">
								<div>
									<h3 className="text-sm font-semibold">
										Mihomo Proxy Providers
									</h3>
									<p className="text-xs text-muted-foreground">
										每次 NodePlane 巡检完成后自动同步，也可单独点击刷新。
									</p>
								</div>
								<Button
									size="sm"
									loading={refreshMut.isPending}
									onClick={() => handleRefreshAll([])}
								>
									<RefreshCw className="size-3.5" />
									全部刷新
								</Button>
							</div>
							<div className="grid gap-3 md:grid-cols-2">
								{(providersQuery.data?.providers ?? []).map((p) => (
									<div
										key={p.name}
										className="flex items-center justify-between rounded-xl border border-border bg-background/60 p-3.5"
									>
										<div className="min-w-0">
											<div className="flex items-center gap-2">
												<span className="font-medium text-sm">{p.name}</span>
												<Badge tone="neutral">{p.vehicle_type}</Badge>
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
						</Card>

						<Card className="p-5">
							<h3 className="text-sm font-semibold">分场景质量门禁导出 URL</h3>
							<p className="mt-1 mb-4 text-xs text-muted-foreground">
								基于 NodePlane 综合评分与平台解锁精筛 Top-N 节点，供 Mihomo
								proxy-providers 直接拉取。
							</p>
							<div className="space-y-2.5">
								{EXPORT_PRESETS.map((preset) => {
									const fullUrl = `${origin}/api/export/all?token=${apiKey}&${preset.params}`;
									return (
										<div
											key={preset.name}
											className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background/60 p-3"
										>
											<div className="min-w-0 flex-1">
												<p className="text-xs font-medium">{preset.name}</p>
												<code className="mt-1 block truncate font-mono text-[11px] text-muted-foreground">
													{fullUrl}
												</code>
											</div>
											<CopyButton text={fullUrl} />
										</div>
									);
								})}
							</div>
						</Card>

						<Card className="p-5">
							<h3 className="mb-3 text-sm font-semibold">同步下发历史</h3>
							<div className="overflow-x-auto">
								<table className="w-full text-left text-xs">
									<thead className="border-b border-border text-muted-foreground">
										<tr>
											<th className="py-2 pr-4">时间</th>
											<th className="py-2 pr-4">触发方式</th>
											<th className="py-2 pr-4">状态</th>
											<th className="py-2 pr-4">订阅池</th>
											<th className="py-2 pr-4">耗时</th>
											<th className="py-2">信息</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-border/60">
										{(syncLogsQuery.data?.logs ?? []).map((log) => (
											<tr key={log.id}>
												<td className="py-2 pr-4 whitespace-nowrap">
													{new Date(log.created_at).toLocaleString()}
												</td>
												<td className="py-2 pr-4">{log.trigger_type}</td>
												<td className="py-2 pr-4">
													<Badge
														tone={
															log.status === "succeeded"
																? "success"
																: log.status === "partial"
																	? "warning"
																	: "danger"
														}
													>
														{log.status}
													</Badge>
												</td>
												<td className="py-2 pr-4">
													{log.providers.join(", ") || "—"}
												</td>
												<td className="py-2 pr-4 tabular-nums">
													{log.duration_ms} ms
												</td>
												<td className="py-2 text-muted-foreground">
													{log.error_message || "OK"}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</Card>
					</div>
				)}

				{tab === "connections" && (
					<Card className="p-5">
						<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
							<div className="relative min-w-[240px] flex-1 max-w-sm">
								<Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
								<Input
									value={connSearch}
									onChange={(e) => setConnSearch(e.target.value)}
									placeholder="过滤域名、源 IP、出站节点、规则组..."
									className="pl-9"
								/>
							</div>
							<Button
								variant="outline"
								size="sm"
								className="text-danger"
								onClick={() => setCloseAllOpen(true)}
							>
								<Trash2 className="size-3.5" />
								断开全部连接
							</Button>
						</div>
						<div className="overflow-x-auto">
							<table className="w-full text-left text-xs">
								<thead className="border-b border-border text-muted-foreground">
									<tr>
										<th className="py-2 pr-3">目标主机</th>
										<th className="py-2 pr-3">来源</th>
										<th className="py-2 pr-3">业务组</th>
										<th className="py-2 pr-3">出站节点</th>
										<th className="py-2 pr-3">上传 / 下载</th>
										<th className="py-2 text-right">操作</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-border/60">
									{filteredConnections.map((c) => (
										<tr key={c.id}>
											<td className="max-w-[260px] truncate py-2 pr-3 font-medium">
												{c.host || c.dest_ip}:{c.dest_port}
											</td>
											<td className="py-2 pr-3 text-muted-foreground">
												{c.source_ip || "—"}
												{c.process ? ` · ${c.process}` : ""}
											</td>
											<td className="py-2 pr-3">
												<Badge
													tone={c.rule_group === "Claude" ? "info" : "neutral"}
												>
													{c.rule_group}
												</Badge>
											</td>
											<td className="max-w-[220px] truncate py-2 pr-3">
												{c.outbound}
											</td>
											<td className="py-2 pr-3 whitespace-nowrap tabular-nums">
												↑ {formatBytes(c.upload)} / ↓ {formatBytes(c.download)}
											</td>
											<td className="py-2 text-right">
												<Button
													size="sm"
													variant="ghost"
													aria-label="Close connection"
													onClick={() =>
														closeConnMut.mutate(c.id, {
															onSuccess: () => toast.success("连接已断开"),
														})
													}
												>
													<X className="size-3.5" />
												</Button>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</Card>
				)}

				{tab === "rules" && (
					<Card className="p-5">
						<div className="mb-4 flex items-center gap-3">
							<div className="relative min-w-[240px] flex-1 max-w-sm">
								<Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
								<Input
									value={ruleSearch}
									onChange={(e) => setRuleSearch(e.target.value)}
									placeholder="搜索规则域名、CIDR 或目标策略组..."
									className="pl-9"
								/>
							</div>
							<span className="text-xs text-muted-foreground">
								共 {rulesQuery.data?.rules.length ?? 0} 条规则（展示前 200 条）
							</span>
						</div>
						<div className="overflow-x-auto">
							<table className="w-full text-left text-xs">
								<thead className="border-b border-border text-muted-foreground">
									<tr>
										<th className="py-2 pr-3">类型</th>
										<th className="py-2 pr-3">匹配条件</th>
										<th className="py-2 pr-3">目标策略组</th>
										<th className="py-2 text-right">条目数</th>
									</tr>
								</thead>
								<tbody className="divide-y divide-border/60">
									{filteredRules.map((r, idx) => (
										<tr key={`${r.type}-${r.payload}-${idx}`}>
											<td className="py-2 pr-3 font-mono text-muted-foreground">
												{r.type}
											</td>
											<td className="py-2 pr-3 font-mono">{r.payload}</td>
											<td className="py-2 pr-3">
												<Badge
													tone={r.proxy === "Claude" ? "success" : "neutral"}
												>
													{r.proxy}
												</Badge>
											</td>
											<td className="py-2 text-right tabular-nums">{r.size}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</Card>
				)}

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
			<div className="mb-3 flex items-start justify-between gap-2">
				<div className="min-w-0">
					<div className="flex flex-wrap items-center gap-2">
						<h3 className="text-sm font-semibold">{group.name}</h3>
						<Badge tone="neutral">{group.type}</Badge>
						{group.is_claude_group && (
							<Badge tone="success">
								<Lock className="size-3" />
								仅限住宅节点
							</Badge>
						)}
					</div>
					<p className="mt-1 truncate text-xs text-muted-foreground">
						当前出站：<span className="font-medium text-foreground">{group.now || "—"}</span>
					</p>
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
			</div>

			<div className="grid max-h-64 gap-1.5 overflow-y-auto pr-1">
				{group.candidates.map((item) => {
					const active = group.now === item.name;
					const blocked = Boolean(item.blocked_reason);
					return (
						<div
							key={item.name}
							className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition-colors ${
								active
									? "border-primary/50 bg-primary/8"
									: blocked
										? "border-border/50 bg-muted/40 opacity-60"
										: "border-border/70 bg-background/60"
							}`}
							title={item.blocked_reason || undefined}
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
				})}
			</div>
		</Card>
	);
}
