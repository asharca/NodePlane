import { createFileRoute } from "@tanstack/react-router";
import {
	Ban,
	CheckCircle2,
	ClipboardList,
	Plus,
	RefreshCw,
	SearchX,
	ShieldCheck,
	XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
	Page,
	PageHeader,
	Panel,
	SearchInput,
	StatusBadge,
} from "@/components/layout-primitives";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { RequestError } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { usePageCommands } from "@/lib/shortcuts";
import { toast } from "@/lib/toast";
import { scheduleUndoableAction } from "@/lib/undo";
import {
	useAdminOverseasOverview,
	useAdminReviewOverseasRequest,
	useAdminRevokeOverseasGrant,
	useAdminSyncOverseasROS,
	useAdminUpsertOverseasGrant,
	useToggleOverseasAccess,
} from "@/queries";

export const Route = createFileRoute("/oversea-access")({
	component: OverseaAccessScreen,
});

const DURATION_LABELS: Record<string, string> = {
	"2h": "2 小时",
	"24h": "24 小时",
	today: "当天有效",
	timed: "限时权限",
	"7d": "7 天",
	permanent: "长期权限",
};

const SITE_LABELS: Record<string, string> = {
	guiyang: "贵阳",
	zhuhailu: "遵义",
	zunyi: "遵义",
};

function labelSite(site: string): string {
	if (!site) return "—";
	return SITE_LABELS[site.toLowerCase()] ?? site;
}

const DURATION_OPTIONS = [
	{ value: "", label: "按申请时长" },
	{ value: "2h", label: "2 小时" },
	{ value: "today", label: "当天有效" },
	{ value: "7d", label: "7 天" },
	{ value: "permanent", label: "长期权限" },
] as const;

const AUDIT_ACTION_LABELS: Record<
	string,
	{ label: string; tone: "info" | "success" | "danger" | "warning" | "neutral" }
> = {
	apply: { label: "提交申请", tone: "info" },
	approve: { label: "批准授权", tone: "success" },
	reject: { label: "驳回申请", tone: "danger" },
	cancel: { label: "撤回申请", tone: "neutral" },
	toggle: { label: "切换开关", tone: "info" },
	toggle_on: { label: "开启通道", tone: "success" },
	toggle_off: { label: "关闭通道", tone: "neutral" },
	direct_grant: { label: "直接授权", tone: "success" },
	upsert_grant: { label: "更新授权", tone: "info" },
	revoke: { label: "收回授权", tone: "danger" },
	ros_sync: { label: "ROS 同步", tone: "info" },
	expire: { label: "到期回收", tone: "warning" },
};

function labelAuditAction(action: string) {
	return (
		AUDIT_ACTION_LABELS[action.toLowerCase()] ?? {
			label: action,
			tone: "neutral" as const,
		}
	);
}

function fmtDateTime(iso: string): string {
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

export function OverseaAccessScreen() {
	const overviewQuery = useAdminOverseasOverview();
	const reviewMut = useAdminReviewOverseasRequest();
	const grantMut = useAdminUpsertOverseasGrant();
	const revokeMut = useAdminRevokeOverseasGrant();
	const syncMut = useAdminSyncOverseasROS();
	const toggleMut = useToggleOverseasAccess();

	const [tab, setTab] = useState<"pending" | "grants" | "audit">("pending");
	const [grantSearch, setGrantSearch] = useState("");
	const [pendingRevokeIds, setPendingRevokeIds] = useState<Set<string>>(
		() => new Set(),
	);
	const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
	const [reviewDurations, setReviewDurations] = useState<
		Record<string, string>
	>({});
	const [reviewScopes, setReviewScopes] = useState<
		Record<string, { oversea: boolean; zunyi: boolean }>
	>({});

	// Direct grant modal
	const [grantOpen, setGrantOpen] = useState(false);
	const [grantIP, setGrantIP] = useState("");
	const [grantOwner, setGrantOwner] = useState("");
	const [grantDuration, setGrantDuration] = useState("today");
	const [grantAllowOversea, setGrantAllowOversea] = useState(true);
	const [grantAllowZunyi, setGrantAllowZunyi] = useState(false);
	const [grantEnabled, setGrantEnabled] = useState(true);
	const [grantNote, setGrantNote] = useState("");

	const data = overviewQuery.data;
	const stats = data?.stats;
	const pending = Array.isArray(data?.pending_requests)
		? data.pending_requests
		: [];
	const recent = Array.isArray(data?.recent_requests)
		? data.recent_requests
		: [];
	const grants = Array.isArray(data?.grants) ? data.grants : [];
	const auditLogs = Array.isArray(data?.audit_logs) ? data.audit_logs : [];

	const filteredGrants = useMemo(() => {
		const q = grantSearch.trim().toLowerCase();
		if (!q) return grants;
		return grants.filter((g) =>
			`${g.user_display_name} ${g.username} ${g.device_ip} ${g.site} ${g.router_device}`
				.toLowerCase()
				.includes(q),
		);
	}, [grants, grantSearch]);

	usePageCommands(
		"oversea-access",
		useMemo(
			() => [
				{
					id: "oversea:direct-grant",
					label: "直接授权办公网设备",
					description: "无需员工申请，直接加入 RouterOS 白名单",
					keywords: ["grant", "direct", "授权"],
					icon: <Plus className="size-4" />,
					run: () => setGrantOpen(true),
				},
				{
					id: "oversea:sync-ros",
					label: "全量同步 RouterOS 白名单",
					description: "立即校对并回收到期会话",
					keywords: ["ros", "sync", "同步"],
					icon: <RefreshCw className="size-4" />,
					run: () => handleFullSync(),
				},
				{
					id: "oversea:tab-pending",
					label: `查看待审批申请 (${pending.length})`,
					run: () => setTab("pending"),
				},
				{
					id: "oversea:tab-grants",
					label: `查看已授权设备 (${grants.length})`,
					run: () => setTab("grants"),
				},
			],
			[pending.length, grants.length],
		),
	);

	function getReqScopes(req: gateway.OverseaAccessRequest) {
		return (
			reviewScopes[req.id] ?? {
				oversea: req.request_oversea,
				zunyi: req.request_zunyi_server,
			}
		);
	}

	function handleReview(req: gateway.OverseaAccessRequest, approve: boolean) {
		const scopes = getReqScopes(req);
		if (approve && !scopes.oversea && !scopes.zunyi) {
			toast.error("请至少保留一项授权范围（海外节点或遵义服务器）");
			return;
		}
		reviewMut.mutate(
			{
				id: req.id,
				params: {
					approve,
					duration: approve ? (reviewDurations[req.id] ?? "") : "",
					note: reviewNotes[req.id] ?? "",
					grant_oversea: approve ? scopes.oversea : false,
					grant_zunyi_server: approve ? scopes.zunyi : false,
				},
			},
			{
				onSuccess: () => {
					toast.success(
						approve
							? `已批准 ${req.user_display_name || req.device_ip} 并同步至 ${req.router_device}`
							: `已驳回 ${req.user_display_name || req.device_ip} 的申请`,
					);
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "审批操作失败");
				},
			},
		);
	}

	function handleCreateGrant(e: React.FormEvent) {
		e.preventDefault();
		if (!grantIP.trim()) {
			toast.error("请输入内网设备 IP");
			return;
		}
		if (!grantAllowOversea && !grantAllowZunyi) {
			toast.error("请至少勾选一项授权范围（海外节点或遵义服务器）");
			return;
		}
		grantMut.mutate(
			{
				device_ip: grantIP.trim(),
				duration: grantDuration,
				allow_oversea: grantAllowOversea,
				enabled: grantAllowOversea && grantEnabled,
				allow_zunyi_server: grantAllowZunyi,
				zunyi_server_enabled: grantAllowZunyi && grantEnabled,
				user_name: grantOwner.trim(),
				note: grantNote.trim(),
			},
			{
				onSuccess: (g) => {
					toast.success(
						`已保存 ${g.device_ip} 授权（ROS 同步：${g.ros_synced ? "成功" : "待重试"}）`,
					);
					setGrantOpen(false);
					setGrantIP("");
					setGrantOwner("");
					setGrantNote("");
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "直接授权失败");
				},
			},
		);
	}

	function handleRevoke(g: gateway.OverseaAccessGrant) {
		scheduleUndoableAction({
			title: `已收回 ${g.device_ip} 的访问授权`,
			description: "5 秒后从 RouterOS 白名单摘除 · 可点击撤销恢复",
			undoneTitle: `已取消收回 ${g.device_ip} 授权`,
			errorTitle: "收回授权失败，已恢复",
			durationMs: 5500,
			onOptimistic: () => {
				setPendingRevokeIds((prev) => new Set(prev).add(g.id));
			},
			onUndo: () => {
				setPendingRevokeIds((prev) => {
					const next = new Set(prev);
					next.delete(g.id);
					return next;
				});
			},
			onCommit: () =>
				new Promise((resolve, reject) => {
					revokeMut.mutate(g.id, {
						onSuccess: (res) => {
							setPendingRevokeIds((prev) => {
								const next = new Set(prev);
								next.delete(g.id);
								return next;
							});
							resolve(res);
						},
						onError: (err) => reject(err),
					});
				}),
		});
	}

	function handleAdminToggle(
		g: gateway.OverseaAccessGrant,
		scope: "oversea" | "zunyi_server",
		nextEnabled: boolean,
	) {
		const scopeLabel = scope === "zunyi_server" ? "遵义服务器" : "海外节点";
		toggleMut.mutate(
			{
				device_ip: g.device_ip,
				scope,
				enabled: nextEnabled,
				duration: nextEnabled ? g.grant_mode : "",
			},
			{
				onSuccess: () =>
					toast.success(
						nextEnabled
							? `已开启 ${g.device_ip} ${scopeLabel}`
							: `已关闭 ${g.device_ip} ${scopeLabel}`,
					),
				onError: (err) =>
					toast.error(isApiError(err) ? err.message : "切换失败"),
			},
		);
	}

	function handleFullSync() {
		syncMut.mutate(undefined, {
			onSuccess: (r) => {
				toast.success(
					`ROS 同步完成：已同步 ${r.reconciled} 条，自动回收 ${r.expired} 条${r.errors > 0 ? `，失败 ${r.errors} 条` : ""}`,
				);
			},
			onError: (err) => toast.error(isApiError(err) ? err.message : "同步失败"),
		});
	}

	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-7xl pb-12">
				<PageHeader
					title="公司网络准入自助与审批"
					description="管理员工自助提交的「公司海外节点」与「遵义服务器」访问申请及白名单状态，实时同步至 RouterOS。"
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<Button
								variant="outline"
								size="sm"
								loading={syncMut.isPending}
								onClick={handleFullSync}
							>
								<RefreshCw className="size-3.5" />
								全量同步 ROS
							</Button>
							<Button size="sm" onClick={() => setGrantOpen(true)}>
								<Plus className="size-3.5" />
								直接授权设备
							</Button>
						</div>
					}
				/>

				<Disclosure
					className="mb-5"
					icon={<ShieldCheck className="size-3.5 text-primary" />}
					title="灰度准入控制运行中"
					summary="同步写入 RouterOS OVERSEA-PORTAL-USERS / ZUNYI-SERVER-USERS"
				>
					<p className="text-muted-foreground text-xs leading-5">
						所有批准/开启状态会按范围分别写入 RouterOS 的{" "}
						<code className="font-mono text-foreground">
							OVERSEA-PORTAL-USERS
						</code>
						（海外节点）与{" "}
						<code className="font-mono text-foreground">
							ZUNYI-SERVER-USERS
						</code>
						（遵义服务器）地址列表，仅对已接入灰度防火墙链的测试设备拦截放行，不影响其余办公网段。
					</p>
				</Disclosure>

				{/* KPI Cards (intent-driven: click to switch tabs) */}
				<div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<button
						type="button"
						onClick={() => setTab("pending")}
						className="text-left"
					>
						<Card
							size="compact"
							className="h-full gap-1.5 p-4 transition-colors hover:border-border-strong"
						>
							<span className="text-muted-foreground text-xs">待审批申请</span>
							<p className="mt-1 font-semibold text-2xl tabular-nums">
								{stats?.pending_count ?? 0}
							</p>
							<p className="text-muted-foreground text-xs">
								历史已处理 {recent.length} 条 · 点击查看
							</p>
						</Card>
					</button>
					<button
						type="button"
						onClick={() => setTab("grants")}
						className="text-left"
					>
						<Card
							size="compact"
							className="h-full gap-1.5 p-4 transition-colors hover:border-border-strong"
						>
							<span className="text-muted-foreground text-xs">
								当前开启加速中
							</span>
							<p className="mt-1 font-semibold text-2xl text-primary tabular-nums">
								{stats?.active_count ?? 0}
							</p>
							<p className="text-muted-foreground text-xs">
								仅未过期且处于开启状态的设备
							</p>
						</Card>
					</button>
					<button
						type="button"
						onClick={() => setTab("grants")}
						className="text-left"
					>
						<Card
							size="compact"
							className="h-full gap-1.5 p-4 transition-colors hover:border-border-strong"
						>
							<span className="text-muted-foreground text-xs">
								累计授权设备
							</span>
							<p className="mt-1 font-semibold text-2xl tabular-nums">
								{stats?.total_grants ?? 0}
							</p>
							<p className="text-muted-foreground text-xs">
								到期后系统自动从 ROS 列表摘除
							</p>
						</Card>
					</button>
					<Card size="compact" className="gap-1.5 p-4">
						<div className="flex items-center justify-between gap-2">
							<span className="text-muted-foreground text-xs">
								RouterOS 联动状态
							</span>
							<StatusBadge
								tone={
									!stats?.ros_ready
										? "warning"
										: (stats?.failed_syncs ?? 0) > 0
											? "danger"
											: "success"
								}
								label={
									!stats?.ros_ready
										? "未配置"
										: (stats?.failed_syncs ?? 0) > 0
											? "存在异常"
											: "运行正常"
								}
							/>
						</div>
						<p className="mt-1 font-semibold text-2xl tabular-nums">
							{!stats?.ros_ready
								? "—"
								: (stats?.failed_syncs ?? 0) > 0
									? `${stats?.failed_syncs} 条待重试`
									: "已就绪"}
						</p>
						<p className="text-muted-foreground text-xs">
							每分钟自动巡检回收到期会话
						</p>
					</Card>
				</div>

				<Panel
					title="准入控制列表"
					description="审批通过后自动绑定员工与设备归属关系（同步反映到流量分析页「按人分析」中）。"
				>
					<div className="space-y-4">
						<Tabs
							value={tab}
							onValueChange={(v) => setTab(v as "pending" | "grants" | "audit")}
							variant="pill"
						>
							<TabsList aria-label="审批管理视图">
								<TabsTrigger value="pending">
									待审批 ({pending.length})
								</TabsTrigger>
								<TabsTrigger value="grants">
									已授权设备 ({grants.length})
								</TabsTrigger>
								<TabsTrigger value="audit">
									操作审计日志 ({auditLogs.length})
								</TabsTrigger>
							</TabsList>
						</Tabs>

						{overviewQuery.isLoading ? (
							<div className="space-y-2">
								<Skeleton className="h-24 w-full rounded-xl" />
								<Skeleton className="h-24 w-full rounded-xl" />
							</div>
						) : overviewQuery.isError ? (
							<RequestError
								compact
								title="加载审批列表失败"
								description="无法获取准入审批与设备授权状态，请稍后重试。"
								onRetry={() => void overviewQuery.refetch()}
								retrying={overviewQuery.isFetching}
							/>
						) : tab === "pending" ? (
							<div className="space-y-4">
								{pending.length === 0 ? (
									<EmptyState
										icon={CheckCircle2}
										title="当前暂无待审批的海外加速申请"
										description="所有员工申请均已处理完毕，您也可以直接为指定设备下发授权。"
										action={
											<div className="flex flex-wrap items-center justify-center gap-2">
												<Button
													size="sm"
													variant="outline"
													onClick={() => setTab("grants")}
												>
													查看已授权设备 ({grants.length})
												</Button>
												<Button size="sm" onClick={() => setGrantOpen(true)}>
													<Plus className="size-3.5" />
													直接授权设备
												</Button>
											</div>
										}
									/>
								) : (
									<div className="space-y-3">
										{pending.map((r) => {
											const sc = getReqScopes(r);
											return (
												<div
													key={r.id}
													className="rounded-xl border border-border p-4"
												>
													<div className="flex flex-wrap items-start justify-between gap-4">
														<div className="space-y-1">
															<div className="flex flex-wrap items-center gap-2">
																<span className="font-semibold">
																	{r.user_display_name || r.username}
																</span>
																{r.user_email && (
																	<span className="text-muted-foreground text-xs">
																		{r.user_email}
																	</span>
																)}
																<Badge tone="info">{labelSite(r.site)}</Badge>
																<span className="font-mono text-muted-foreground text-xs">
																	{r.device_ip}
																</span>
																{r.request_oversea && (
																	<Badge tone="neutral">申请：海外节点</Badge>
																)}
																{r.request_zunyi_server && (
																	<Badge tone="neutral">申请：遵义服务器</Badge>
																)}
															</div>
															<p className="text-muted-foreground text-xs">
																申请时长：
																<strong className="text-foreground">
																	{DURATION_LABELS[r.requested_duration] ??
																		r.requested_duration}
																</strong>{" "}
																· 提交于 {fmtDateTime(r.created_at)}
															</p>
															<p className="text-sm">用途：{r.reason}</p>
														</div>

														<div className="flex flex-col gap-2 sm:items-end">
															<div className="flex flex-wrap items-center gap-3 text-xs">
																<Checkbox
																	checked={sc.oversea}
																	onCheckedChange={(checked) =>
																		setReviewScopes((prev) => ({
																			...prev,
																			[r.id]: {
																				...sc,
																				oversea: checked,
																			},
																		}))
																	}
																	label="批海外节点"
																/>
																<Checkbox
																	checked={sc.zunyi}
																	onCheckedChange={(checked) =>
																		setReviewScopes((prev) => ({
																			...prev,
																			[r.id]: {
																				...sc,
																				zunyi: checked,
																			},
																		}))
																	}
																	label="批遵义服务器"
																/>
															</div>
															<div className="flex flex-wrap items-center gap-2">
																<Select
																	value={reviewDurations[r.id] ?? ""}
																	onValueChange={(value) =>
																		setReviewDurations((prev) => ({
																			...prev,
																			[r.id]: value,
																		}))
																	}
																>
																	<SelectTrigger
																		className="h-8 w-auto min-w-[6rem] text-xs"
																		aria-label="审批授权时长"
																	>
																		<SelectValue placeholder="选择时长" />
																	</SelectTrigger>
																	<SelectContent>
																		{DURATION_OPTIONS.map((opt) => (
																			<SelectItem
																				key={opt.value}
																				value={opt.value}
																			>
																				{opt.label}
																			</SelectItem>
																		))}
																	</SelectContent>
																</Select>
																<input
																	id={`review-note-${r.id}`}
																	name={`review-note-${r.id}`}
																	aria-label={`审批 ${r.user_display_name || r.username} 备注`}
																	type="text"
																	placeholder="可选审批备注"
																	value={reviewNotes[r.id] ?? ""}
																	onChange={(e) =>
																		setReviewNotes((prev) => ({
																			...prev,
																			[r.id]: e.target.value,
																		}))
																	}
																	className="h-8 w-44 rounded-lg border border-border-strong/75 bg-background px-2.5 text-xs outline-none transition-colors hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-ring/25"
																/>
															</div>
															<div className="flex items-center gap-2">
																<Button
																	size="sm"
																	variant="outline"
																	className="text-danger"
																	disabled={
																		reviewMut.isPending &&
																		reviewMut.variables?.id === r.id
																	}
																	onClick={() => handleReview(r, false)}
																>
																	<XCircle className="size-3.5" />
																	驳回
																</Button>
																<Button
																	size="sm"
																	loading={
																		reviewMut.isPending &&
																		reviewMut.variables?.id === r.id
																	}
																	onClick={() => handleReview(r, true)}
																>
																	<CheckCircle2 className="size-3.5" />
																	批准并同步
																</Button>
															</div>
														</div>
													</div>
												</div>
											);
										})}
									</div>
								)}

								{recent.length > 0 && (
									<div className="pt-2">
										<h3 className="mb-2 font-semibold text-muted-foreground text-xs">
											近期已处理申请
										</h3>
										<div className="overflow-x-auto rounded-xl border border-border bg-background">
											<table className="w-full text-xs">
												<thead>
													<tr className="border-border border-b bg-muted/50 text-left text-muted-foreground">
														<th className="px-3 py-2 font-medium">申请人</th>
														<th className="px-3 py-2 font-medium">设备 IP</th>
														<th className="px-3 py-2 font-medium">站点</th>
														<th className="px-3 py-2 font-medium">申请范围</th>
														<th className="px-3 py-2 font-medium">申请时长</th>
														<th className="px-3 py-2 font-medium">状态</th>
														<th className="px-3 py-2 font-medium">
															审批人 / 备注
														</th>
														<th className="px-3 py-2 text-right font-medium">
															时间
														</th>
													</tr>
												</thead>
												<tbody className="divide-y divide-border">
													{recent.map((r) => (
														<tr key={r.id}>
															<td className="px-3 py-2 font-medium">
																{r.user_display_name || r.username}
															</td>
															<td className="px-3 py-2 font-mono">
																{r.device_ip}
															</td>
															<td className="whitespace-nowrap px-3 py-2">
																{labelSite(r.site)}
															</td>
															<td className="px-3 py-2">
																<div className="flex flex-wrap gap-1">
																	{r.request_oversea && (
																		<Badge tone="neutral">海外</Badge>
																	)}
																	{r.request_zunyi_server && (
																		<Badge tone="neutral">遵义服务器</Badge>
																	)}
																</div>
															</td>
															<td className="px-3 py-2">
																{DURATION_LABELS[r.requested_duration] ??
																	r.requested_duration}
															</td>
															<td className="px-3 py-2">
																<Badge
																	tone={
																		r.status === "approved"
																			? "success"
																			: r.status === "rejected"
																				? "danger"
																				: "neutral"
																	}
																>
																	{r.status === "approved"
																		? "已批准"
																		: r.status === "rejected"
																			? "已驳回"
																			: "已撤回"}
																</Badge>
															</td>
															<td className="px-3 py-2 text-muted-foreground">
																{r.reviewed_by_name}
																{r.review_note ? ` · ${r.review_note}` : ""}
															</td>
															<td className="px-3 py-2 text-right text-muted-foreground">
																{fmtDateTime(r.updated_at)}
															</td>
														</tr>
													))}
												</tbody>
											</table>
										</div>
									</div>
								)}
							</div>
						) : tab === "grants" ? (
							grants.length === 0 ? (
								<EmptyState
									icon={ShieldCheck}
									title="暂无已授权设备记录"
									description="审批通过员工申请或点击「直接授权设备」后，授权记录会显示在此。"
									action={
										<Button size="sm" onClick={() => setGrantOpen(true)}>
											<Plus className="size-3.5" />
											直接授权设备
										</Button>
									}
								/>
							) : (
								<div className="space-y-3">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<SearchInput
											label="搜索已授权设备"
											value={grantSearch}
											onChange={(v) => setGrantSearch(v)}
											onClear={() => setGrantSearch("")}
											placeholder="搜索归属人、设备 IP 或站点…"
											className="w-64"
										/>
										<span className="text-muted-foreground text-xs tabular-nums">
											显示 {filteredGrants.length} / {grants.length} 台设备
										</span>
									</div>
									{filteredGrants.length === 0 ? (
										<EmptyState
											icon={SearchX}
											title="没有匹配的已授权设备"
											action={
												<Button
													size="sm"
													variant="outline"
													onClick={() => setGrantSearch("")}
												>
													清空搜索
												</Button>
											}
										/>
									) : (
										<div className="overflow-x-auto rounded-xl border border-border bg-background">
											<table className="w-full min-w-[820px] text-xs">
												<thead>
													<tr className="border-border border-b bg-muted/50 text-left text-muted-foreground">
														<th className="whitespace-nowrap px-3 py-2.5 font-medium">
															归属人
														</th>
														<th className="whitespace-nowrap px-3 py-2.5 font-medium">
															设备 IP
														</th>
														<th className="whitespace-nowrap px-3 py-2.5 font-medium">
															站点 / 路由
														</th>
														<th className="whitespace-nowrap px-3 py-2.5 font-medium">
															授权上限
														</th>
														<th className="whitespace-nowrap px-3 py-2.5 font-medium">
															状态
														</th>
														<th className="whitespace-nowrap px-3 py-2.5 font-medium">
															ROS 同步
														</th>
														<th className="whitespace-nowrap px-3 py-2.5 font-medium">
															会话到期
														</th>
														<th className="whitespace-nowrap px-3 py-2.5 text-right font-medium">
															操作
														</th>
													</tr>
												</thead>
												<tbody className="divide-y divide-border">
													{filteredGrants.map((g) => {
														const isRevoked =
															g.revoked || pendingRevokeIds.has(g.id);
														const togglingOversea =
															toggleMut.isPending &&
															toggleMut.variables?.device_ip === g.device_ip &&
															toggleMut.variables?.scope === "oversea";
														const togglingZunyi =
															toggleMut.isPending &&
															toggleMut.variables?.device_ip === g.device_ip &&
															toggleMut.variables?.scope === "zunyi_server";
														const siteLabel = labelSite(g.site);
														const showRouter =
															g.router_device &&
															g.router_device.toLowerCase() !==
																g.site.toLowerCase();
														return (
															<tr key={g.id} className="hover:bg-muted/10">
																<td className="whitespace-nowrap px-3 py-2.5 font-medium">
																	{g.user_display_name || g.username || "—"}
																</td>
																<td className="whitespace-nowrap px-3 py-2.5 font-mono">
																	{g.device_ip}
																</td>
																<td className="whitespace-nowrap px-3 py-2.5">
																	{siteLabel}
																	{showRouter ? (
																		<>
																			{" · "}
																			<span className="font-mono text-muted-foreground">
																				{g.router_device}
																			</span>
																		</>
																	) : null}
																</td>
																<td className="whitespace-nowrap px-3 py-2.5">
																	{DURATION_LABELS[g.grant_mode] ??
																		g.grant_mode}
																</td>
																<td className="px-3 py-2">
																	{isRevoked ? (
																		<Badge tone="danger">
																			{pendingRevokeIds.has(g.id)
																				? "收回中…"
																				: "已收回"}
																		</Badge>
																	) : (
																		<div className="flex flex-wrap gap-1">
																			{g.allow_oversea && (
																				<Badge
																					tone={
																						g.enabled ? "success" : "neutral"
																					}
																				>
																					海外：{g.enabled ? "开启" : "关闭"}
																				</Badge>
																			)}
																			{g.allow_zunyi_server && (
																				<Badge
																					tone={
																						g.zunyi_server_enabled
																							? "success"
																							: "neutral"
																					}
																				>
																					遵义：
																					{g.zunyi_server_enabled
																						? "开启"
																						: "关闭"}
																				</Badge>
																			)}
																		</div>
																	)}
																</td>
																<td className="px-3 py-2">
																	{g.ros_synced ? (
																		<StatusBadge
																			tone="success"
																			label="已同步"
																		/>
																	) : (
																		<span
																			className="text-danger"
																			title={g.ros_sync_error}
																		>
																			{g.ros_sync_error || "待同步"}
																		</span>
																	)}
																</td>
																<td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground tabular-nums">
																	{fmtDateTime(
																		g.session_expires_at ||
																			g.zunyi_session_expires_at ||
																			g.expires_at,
																	)}
																</td>
																<td className="whitespace-nowrap px-3 py-2.5 text-right">
																	<div className="inline-flex flex-nowrap items-center justify-end gap-1.5">
																		{!isRevoked && (
																			<>
																				{g.allow_oversea && (
																					<Button
																						size="sm"
																						variant="outline"
																						loading={togglingOversea}
																						onClick={() =>
																							handleAdminToggle(
																								g,
																								"oversea",
																								!g.enabled,
																							)
																						}
																					>
																						{g.enabled ? "海外关" : "海外开"}
																					</Button>
																				)}
																				{g.allow_zunyi_server && (
																					<Button
																						size="sm"
																						variant="outline"
																						loading={togglingZunyi}
																						onClick={() =>
																							handleAdminToggle(
																								g,
																								"zunyi_server",
																								!g.zunyi_server_enabled,
																							)
																						}
																					>
																						{g.zunyi_server_enabled
																							? "服务器关"
																							: "服务器开"}
																					</Button>
																				)}
																				<Button
																					size="sm"
																					variant="outline"
																					className="text-danger"
																					onClick={() => handleRevoke(g)}
																				>
																					<Ban className="size-3" />
																					收回
																				</Button>
																			</>
																		)}
																	</div>
																</td>
															</tr>
														);
													})}
												</tbody>
											</table>
										</div>
									)}
								</div>
							)
						) : auditLogs.length === 0 ? (
							<EmptyState
								icon={ClipboardList}
								title="暂无操作审计日志"
								description="审批、开关切换与 ROS 同步操作都会自动记录在此。"
							/>
						) : (
							<div className="overflow-x-auto rounded-xl border border-border bg-background">
								<table className="w-full text-xs">
									<thead>
										<tr className="border-border border-b bg-muted/50 text-left text-muted-foreground">
											<th className="px-3 py-2 font-medium">时间</th>
											<th className="px-3 py-2 font-medium">操作者</th>
											<th className="px-3 py-2 font-medium">动作</th>
											<th className="px-3 py-2 font-medium">设备 IP / 路由</th>
											<th className="px-3 py-2 font-medium">详情</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-border">
										{auditLogs.map((l) => {
											const meta = labelAuditAction(l.action);
											return (
												<tr key={l.id}>
													<td className="px-3 py-2 text-muted-foreground tabular-nums">
														{fmtDateTime(l.created_at)}
													</td>
													<td className="px-3 py-2 font-medium">
														{l.actor_name}
													</td>
													<td className="px-3 py-2">
														<Badge tone={meta.tone}>{meta.label}</Badge>
													</td>
													<td className="px-3 py-2 font-mono">
														{l.device_ip || "—"}
														{l.router_device ? ` (${l.router_device})` : ""}
													</td>
													<td className="px-3 py-2 text-muted-foreground">
														{l.detail}
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						)}
					</div>
				</Panel>

				<Dialog open={grantOpen} onOpenChange={setGrantOpen}>
					<DialogContent>
						<DialogTitle>直接授权设备（支持单 IP 灰度验证）</DialogTitle>
						<DialogDescription>
							无需员工申请，直接将贵阳或遵义内网设备加入 RouterOS{" "}
							<code className="font-mono">OVERSEA-PORTAL-USERS</code> 或{" "}
							<code className="font-mono">ZUNYI-SERVER-USERS</code> 列表。
						</DialogDescription>
						<form onSubmit={handleCreateGrant} className="mt-4 space-y-4">
							<Input
								label="办公网设备 IP"
								placeholder="例如 192.168.10.55 或 10.0.1.8"
								value={grantIP}
								onChange={(e) => setGrantIP(e.target.value)}
								required
							/>
							<Input
								label="使用人备注（可选）"
								placeholder="例如 张三 / 测试电脑"
								value={grantOwner}
								onChange={(e) => setGrantOwner(e.target.value)}
							/>
							<div className="grid gap-2 text-sm">
								<span className="font-medium">授权范围</span>
								<div className="flex flex-wrap gap-4 text-xs">
									<Checkbox
										checked={grantAllowOversea}
										onCheckedChange={setGrantAllowOversea}
										label="公司海外节点"
									/>
									<Checkbox
										checked={grantAllowZunyi}
										onCheckedChange={setGrantAllowZunyi}
										label="遵义服务器"
									/>
								</div>
							</div>
							<div className="grid gap-2 text-sm">
								<span className="font-medium">授权时长</span>
								<div className="flex flex-wrap gap-1.5">
									{DURATION_OPTIONS.filter((o) => o.value !== "").map((opt) => (
										<Button
											key={opt.value}
											type="button"
											size="sm"
											variant={
												grantDuration === opt.value ? "default" : "outline"
											}
											onClick={() => setGrantDuration(opt.value)}
										>
											{opt.label}
										</Button>
									))}
								</div>
							</div>
							<div className="flex items-center justify-between rounded-xl border border-border p-3">
								<div>
									<p className="font-medium text-sm">
										{grantAllowOversea && grantAllowZunyi
											? "立即开启海外节点与遵义服务器"
											: grantAllowZunyi
												? "立即开启遵义服务器"
												: "立即开启公司海外节点"}
									</p>
									<p className="text-muted-foreground text-xs">
										关闭则仅赋予授权资格，员工可在自助门户随时自行开启
									</p>
								</div>
								<Switch
									checked={grantEnabled}
									onCheckedChange={setGrantEnabled}
								/>
								<div className="flex flex-wrap items-center gap-1.5">
									<span className="text-[11px] text-muted-foreground">
										常用用途：
									</span>
									{QUICK_APPLY_REASONS.map((preset) => (
										<button
											key={preset}
											type="button"
											onClick={() => setApplyReason(preset)}
											className="rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-foreground"
										>
											{preset}
										</button>
									))}
								</div>
							</div>
							<Input
								label="授权说明（可选）"
								placeholder="例如 阶段一灰度验证设备"
								value={grantNote}
								onChange={(e) => setGrantNote(e.target.value)}
							/>
							<DialogFooter>
								<Button
									type="button"
									variant="outline"
									onClick={() => setGrantOpen(false)}
								>
									取消
								</Button>
								<Button type="submit" loading={grantMut.isPending}>
									保存并同步 ROS
								</Button>
							</DialogFooter>
						</form>
					</DialogContent>
				</Dialog>
			</Page>
		</div>
	);
}
