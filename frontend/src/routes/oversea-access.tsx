import { createFileRoute } from "@tanstack/react-router";
import {
	Ban,
	CheckCircle2,
	ClipboardList,
	Clock,
	Globe,
	Laptop,
	Plus,
	Power,
	RefreshCw,
	SearchX,
	Server,
	ShieldCheck,
	Undo2,
	UserRound,
	XCircle,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
	Page,
	PageHeader,
	Panel,
	SearchInput,
	StatusBadge,
	Textarea,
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
	useApplyOverseasAccess,
	useCancelOverseasRequest,
	useMe,
	usePortalMe,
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

const APPLY_DURATION_OPTIONS = [
	{ value: "2h", label: "2 小时" },
	{ value: "today", label: "当天有效" },
	{ value: "7d", label: "7 天" },
	{ value: "permanent", label: "长期权限" },
] as const;

const QUICK_APPLY_REASONS = [
	"管理员日常办公 / 测试机访问",
	"查阅海外技术文档 / GitHub",
	"使用 AI 编程与辅助工具",
	"连接遵义内网服务器与运维排查",
];

const REQUEST_STATUS_MAP: Record<
	string,
	{ label: string; tone: "warning" | "success" | "danger" | "neutral" }
> = {
	pending: { label: "待审批", tone: "warning" },
	approved: { label: "已批准", tone: "success" },
	rejected: { label: "已驳回", tone: "danger" },
	cancelled: { label: "已撤回", tone: "neutral" },
};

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
	admin_grant: { label: "管理员授权", tone: "success" },
	direct_grant: { label: "直接授权", tone: "success" },
	upsert_grant: { label: "更新授权", tone: "info" },
	revoke: { label: "收回授权", tone: "danger" },
	ros_sync: { label: "ROS 同步", tone: "info" },
	auto_expire: { label: "到期回收", tone: "warning" },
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

function isGrantExpired(g: gateway.OverseaAccessGrant): boolean {
	if (!g.expires_at) return false;
	const ts = new Date(g.expires_at).getTime();
	return !Number.isNaN(ts) && ts <= Date.now();
}

function fmtRemaining(iso: string): string {
	if (!iso) return "长期有效";
	const ms = new Date(iso).getTime() - Date.now();
	if (Number.isNaN(ms) || ms <= 0) return "即将到期";
	const mins = Math.round(ms / 60_000);
	if (mins < 60) return `剩余 ${mins} 分钟`;
	const hrs = Math.floor(mins / 60);
	if (hrs < 24) return `剩余 ${hrs} 小时 ${mins % 60} 分钟`;
	const days = Math.floor(hrs / 24);
	return `剩余 ${days} 天 ${hrs % 24} 小时`;
}

export function OverseaAccessScreen() {
	const { data: me } = useMe();
	const portalQuery = usePortalMe();
	const overviewQuery = useAdminOverseasOverview();
	const reviewMut = useAdminReviewOverseasRequest();
	const applyMut = useApplyOverseasAccess();
	const cancelMut = useCancelOverseasRequest();
	const revokeMut = useAdminRevokeOverseasGrant();
	const syncMut = useAdminSyncOverseasROS();
	const toggleMut = useToggleOverseasAccess();

	const [tab, setTab] = useState<"pending" | "grants" | "mine" | "audit">(
		"pending",
	);
	const [grantSearch, setGrantSearch] = useState("");
	const [onlyMyGrants, setOnlyMyGrants] = useState(false);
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

	// Admin apply / add machine modal (machines added belong to operating admin)
	const [applyOpen, setApplyOpen] = useState(false);
	const [applyIP, setApplyIP] = useState("");
	const [applyDeviceName, setApplyDeviceName] = useState("");
	const [applyDuration, setApplyDuration] = useState("today");
	const [applyAllowOversea, setApplyAllowOversea] = useState(true);
	const [applyAllowZunyi, setApplyAllowZunyi] = useState(false);
	const [applyReason, setApplyReason] = useState("");

	const portalData = portalQuery.data;
	const detected = portalData?.detected_device;
	const myGrants = Array.isArray(portalData?.my_grants)
		? portalData.my_grants
		: [];
	const myRequests = Array.isArray(portalData?.my_requests)
		? portalData.my_requests
		: [];
	const currentGrant = portalData?.current_grant ?? null;
	const pendingReq = portalData?.pending_request ?? null;

	const adminUserId = me?.user_id || portalData?.user.user_id || "";
	const adminDisplayName =
		me?.display_name ||
		me?.username ||
		portalData?.user.display_name ||
		portalData?.user.username ||
		"当前管理员";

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
		return grants.filter((g) => {
			if (onlyMyGrants && adminUserId && g.user_id !== adminUserId) {
				return false;
			}
			if (!q) return true;
			return `${g.user_display_name} ${g.username} ${g.device_ip} ${g.device_name ?? ""} ${g.site} ${g.router_device}`
				.toLowerCase()
				.includes(q);
		});
	}, [grants, grantSearch, onlyMyGrants, adminUserId]);

	const detectedIP = detected?.is_office_lan ? detected.ip : "";
	const openApplyModal = useCallback(
		(prefillIP?: string) => {
			const nextIP = prefillIP !== undefined ? prefillIP : detectedIP;
			setApplyIP(nextIP);
			setApplyOpen(true);
		},
		[detectedIP],
	);

	const handleFullSync = useCallback(() => {
		syncMut.mutate(undefined, {
			onSuccess: (r) => {
				toast.success(
					`ROS 同步完成：已同步 ${r.reconciled} 条，自动回收 ${r.expired} 条${r.errors > 0 ? `，失败 ${r.errors} 条` : ""}`,
				);
			},
			onError: (err) => toast.error(isApiError(err) ? err.message : "同步失败"),
		});
	}, [syncMut]);

	usePageCommands(
		"oversea-access",
		useMemo(
			() => [
				{
					id: "oversea:apply-machine",
					label: "申请访问 / 添加机器",
					description: "提交本机或名下其他机器访问申请（机器归属当前管理员）",
					keywords: ["apply", "add", "machine", "申请", "添加机器"],
					icon: <Plus className="size-4" />,
					run: () => openApplyModal(),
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
				{
					id: "oversea:tab-mine",
					label: `查看我的设备与申请 (${myGrants.length})`,
					run: () => setTab("mine"),
				},
			],
			[
				pending.length,
				grants.length,
				myGrants.length,
				openApplyModal,
				handleFullSync,
			],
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

	function handleSubmitApply(e: React.FormEvent) {
		e.preventDefault();
		if (!applyIP.trim()) {
			toast.error("请输入办公网机器 IP");
			return;
		}
		if (!applyAllowOversea && !applyAllowZunyi) {
			toast.error("请至少勾选一项申请范围（海外节点或遵义服务器）");
			return;
		}
		if (!applyReason.trim()) {
			toast.error("请填写申请用途说明");
			return;
		}
		applyMut.mutate(
			{
				device_ip: applyIP.trim(),
				device_name: applyDeviceName.trim(),
				duration: applyDuration,
				reason: applyReason.trim(),
				request_oversea: applyAllowOversea,
				request_zunyi_server: applyAllowZunyi,
			},
			{
				onSuccess: (req) => {
					toast.success(
						`已提交 ${req.device_ip} 访问申请（归属：${adminDisplayName}），请在待审批列表批准后生效`,
					);
					setApplyOpen(false);
					setApplyIP("");
					setApplyDeviceName("");
					setApplyReason("");
					setTab("pending");
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "提交申请失败");
				},
			},
		);
	}

	function handleCancelMyRequest(reqId: string) {
		cancelMut.mutate(reqId, {
			onSuccess: () => toast.success("已撤回访问申请"),
			onError: (err) =>
				toast.error(isApiError(err) ? err.message : "撤回申请失败"),
		});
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

	// handleFullSync defined above with useCallback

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
							<Button size="sm" onClick={() => openApplyModal()}>
								<Plus className="size-3.5" />
								申请 / 添加机器
							</Button>
						</div>
					}
				/>

				<Disclosure
					className="mb-5"
					icon={<ShieldCheck className="size-3.5 text-primary" />}
					title="全员准入审批运行中（含管理员）"
					summary="所有访问均需经过申请与审批，并同步写入 RouterOS 白名单"
				>
					<p className="text-muted-foreground text-xs leading-5">
						包括管理员在内的所有成员均不自动享有海外节点与遵义服务器权限，需通过「申请
						/
						添加机器」或自助门户提交申请并审批通过。管理员添加的机器一律归属到操作管理员名下，并按范围写入
						RouterOS{" "}
						<code className="font-mono text-foreground">
							OVERSEA-PORTAL-USERS
						</code>{" "}
						与{" "}
						<code className="font-mono text-foreground">
							ZUNYI-SERVER-USERS
						</code>{" "}
						地址列表。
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
							onValueChange={(v) =>
								setTab(v as "pending" | "grants" | "mine" | "audit")
							}
							variant="pill"
						>
							<TabsList aria-label="审批管理视图">
								<TabsTrigger value="pending">
									待审批 ({pending.length})
								</TabsTrigger>
								<TabsTrigger value="grants">
									已授权设备 ({grants.length})
								</TabsTrigger>
								<TabsTrigger value="mine">
									我的设备与申请 ({myGrants.length})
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
										title="当前暂无待审批的访问申请"
										description="所有成员及管理员的访问申请均已处理完毕，您也可在此申请本机或添加名下其他机器。"
										action={
											<div className="flex flex-wrap items-center justify-center gap-2">
												<Button
													size="sm"
													variant="outline"
													onClick={() => setTab("grants")}
												>
													查看已授权设备 ({grants.length})
												</Button>
												<Button size="sm" onClick={() => openApplyModal()}>
													<Plus className="size-3.5" />
													申请 / 添加机器
												</Button>
											</div>
										}
									/>
								) : (
									<div className="space-y-3">
										{pending.map((r) => {
											const sc = getReqScopes(r);
											const isMine = adminUserId && r.user_id === adminUserId;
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
																{isMine && <Badge tone="info">本人申请</Badge>}
																{r.user_email && (
																	<span className="text-muted-foreground text-xs">
																		{r.user_email}
																	</span>
																)}
																<Badge tone="info">{labelSite(r.site)}</Badge>
																<span className="font-mono text-muted-foreground text-xs">
																	{r.device_ip}
																</span>
																{r.device_name && (
																	<span className="text-muted-foreground text-xs">
																		({r.device_name})
																	</span>
																)}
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
									description="点击右上角「申请 / 添加机器」提交申请并审批通过后，授权记录会显示在此。"
									action={
										<Button size="sm" onClick={() => openApplyModal()}>
											<Plus className="size-3.5" />
											申请 / 添加机器
										</Button>
									}
								/>
							) : (
								<div className="space-y-3">
									<div className="flex flex-wrap items-center justify-between gap-3">
										<div className="flex flex-wrap items-center gap-3">
											<SearchInput
												label="搜索已授权设备"
												value={grantSearch}
												onChange={(v) => setGrantSearch(v)}
												onClear={() => setGrantSearch("")}
												placeholder="搜索归属人、机器备注、IP 或站点…"
												className="w-64"
											/>
											<Checkbox
												checked={onlyMyGrants}
												onCheckedChange={setOnlyMyGrants}
												label="仅看我名下"
											/>
										</div>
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
																	<div className="flex items-center gap-1.5">
																		<span>
																			{g.user_display_name || g.username || "—"}
																		</span>
																		{adminUserId &&
																			g.user_id === adminUserId && (
																				<Badge tone="info">本人</Badge>
																			)}
																	</div>
																</td>
																<td className="whitespace-nowrap px-3 py-2.5">
																	<div className="font-mono">{g.device_ip}</div>
																	{g.device_name && (
																		<div className="text-[11px] text-muted-foreground">
																			{g.device_name}
																		</div>
																	)}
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
						) : tab === "mine" ? (
							<div className="space-y-5">
								{/* Current detected device + quick add machine */}
								<div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-muted/20 p-4">
									<div className="space-y-1">
										<div className="flex flex-wrap items-center gap-2">
											<span className="font-semibold text-sm">
												当前访问设备：
												<code className="ml-1 font-mono">
													{detected?.ip || "未检测到内网 IP"}
												</code>
											</span>
											{detected?.is_office_lan && (
												<Badge tone="info">{labelSite(detected.site)}</Badge>
											)}
											{detected?.device_name && (
												<span className="text-muted-foreground text-xs">
													({detected.device_name})
												</span>
											)}
										</div>
										<p className="text-muted-foreground text-xs">
											归属人：{adminDisplayName} ·
											管理员名下所有新增或申请的机器均需经审批后开通
										</p>
									</div>
									<div className="flex flex-wrap items-center gap-2">
										{currentGrant &&
										!currentGrant.revoked &&
										!isGrantExpired(currentGrant) ? (
											<>
												{currentGrant.allow_oversea && (
													<Button
														size="sm"
														variant={
															currentGrant.enabled ? "outline" : "default"
														}
														loading={
															toggleMut.isPending &&
															toggleMut.variables?.device_ip ===
																currentGrant.device_ip &&
															toggleMut.variables?.scope === "oversea"
														}
														onClick={() =>
															handleAdminToggle(
																currentGrant,
																"oversea",
																!currentGrant.enabled,
															)
														}
													>
														<Power className="size-3.5" />
														{currentGrant.enabled
															? "关闭当前海外节点"
															: "开启当前海外节点"}
													</Button>
												)}
												{currentGrant.allow_zunyi_server && (
													<Button
														size="sm"
														variant={
															currentGrant.zunyi_server_enabled
																? "outline"
																: "default"
														}
														loading={
															toggleMut.isPending &&
															toggleMut.variables?.device_ip ===
																currentGrant.device_ip &&
															toggleMut.variables?.scope === "zunyi_server"
														}
														onClick={() =>
															handleAdminToggle(
																currentGrant,
																"zunyi_server",
																!currentGrant.zunyi_server_enabled,
															)
														}
													>
														<Server className="size-3.5" />
														{currentGrant.zunyi_server_enabled
															? "关闭当前遵义服务器"
															: "开启当前遵义服务器"}
													</Button>
												)}
											</>
										) : pendingReq ? (
											<Button
												size="sm"
												variant="outline"
												onClick={() => setTab("pending")}
											>
												<Clock className="size-3.5" />
												当前设备审批中 · 前往审批
											</Button>
										) : (
											<Button
												size="sm"
												onClick={() =>
													openApplyModal(
														detected?.is_office_lan ? detected.ip : "",
													)
												}
											>
												<Plus className="size-3.5" />
												{detected?.is_office_lan
													? "申请当前设备权限"
													: "申请 / 添加机器"}
											</Button>
										)}
										<Button
											size="sm"
											variant="outline"
											onClick={() => openApplyModal("")}
										>
											<Plus className="size-3.5" />
											添加其他机器
										</Button>
									</div>
								</div>

								<div className="grid gap-5 lg:grid-cols-2">
									{/* My Grants */}
									<div className="space-y-2.5">
										<h3 className="font-semibold text-sm">
											我名下已授权机器 ({myGrants.length})
										</h3>
										{myGrants.length === 0 ? (
											<EmptyState
												icon={Laptop}
												title="名下暂无已授权机器"
												description="点击上方「申请 / 添加机器」提交申请并在「待审批」批准后，机器会出现在这里。"
											/>
										) : (
											<div className="space-y-2.5">
												{myGrants.map((g) => {
													const expired = isGrantExpired(g);
													const canToggle = !g.revoked && !expired;
													return (
														<div
															key={g.id}
															className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3"
														>
															<div className="min-w-0 space-y-1">
																<div className="flex flex-wrap items-center gap-1.5">
																	<span className="font-medium font-mono text-sm">
																		{g.device_ip}
																	</span>
																	<Badge tone="neutral">
																		{labelSite(g.site)}
																	</Badge>
																	{g.device_name && (
																		<span className="text-muted-foreground text-xs">
																			{g.device_name}
																		</span>
																	)}
																	{g.revoked ? (
																		<Badge tone="danger">已收回</Badge>
																	) : expired ? (
																		<Badge tone="neutral">已过期</Badge>
																	) : (
																		<>
																			{g.allow_oversea && (
																				<Badge
																					tone={
																						g.enabled ? "success" : "neutral"
																					}
																				>
																					<Globe className="mr-1 size-3" />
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
																					<Server className="mr-1 size-3" />
																					遵义：
																					{g.zunyi_server_enabled
																						? "开启"
																						: "关闭"}
																				</Badge>
																			)}
																		</>
																	)}
																</div>
																<p className="text-muted-foreground text-xs">
																	上限：
																	{DURATION_LABELS[g.grant_mode] ??
																		g.grant_mode}
																	{g.enabled && g.session_expires_at
																		? ` · 海外 ${fmtRemaining(g.session_expires_at)}`
																		: ""}
																	{g.zunyi_server_enabled &&
																	g.zunyi_session_expires_at
																		? ` · 遵义 ${fmtRemaining(g.zunyi_session_expires_at)}`
																		: ""}
																</p>
															</div>
															{!g.revoked && (
																<div className="flex shrink-0 flex-wrap items-center gap-1.5">
																	{g.allow_oversea && (
																		<Button
																			size="sm"
																			variant={
																				g.enabled && !expired
																					? "outline"
																					: "default"
																			}
																			disabled={!canToggle}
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
																			variant={
																				g.zunyi_server_enabled && !expired
																					? "outline"
																					: "default"
																			}
																			disabled={!canToggle}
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
																</div>
															)}
														</div>
													);
												})}
											</div>
										)}
									</div>

									{/* My Requests */}
									<div className="space-y-2.5">
										<h3 className="font-semibold text-sm">
											我提交的申请记录 ({myRequests.length})
										</h3>
										{myRequests.length === 0 ? (
											<EmptyState
												icon={Clock}
												title="暂无个人申请记录"
												description="提交的本机或测试机访问申请会显示在这里。"
											/>
										) : (
											<div className="space-y-2.5">
												{myRequests.map((r) => {
													const st = REQUEST_STATUS_MAP[r.status] ?? {
														label: r.status,
														tone: "neutral" as const,
													};
													return (
														<div
															key={r.id}
															className="rounded-xl border border-border p-3 text-xs"
														>
															<div className="flex flex-wrap items-center justify-between gap-2">
																<div className="flex flex-wrap items-center gap-1.5">
																	<span className="font-medium font-mono">
																		{r.device_ip}
																	</span>
																	<span className="text-muted-foreground">
																		({labelSite(r.site)})
																	</span>
																	{r.device_name && (
																		<span className="text-muted-foreground">
																			· {r.device_name}
																		</span>
																	)}
																</div>
																<Badge tone={st.tone}>{st.label}</Badge>
															</div>
															<p className="mt-1 text-muted-foreground">
																范围：
																{r.request_oversea && r.request_zunyi_server
																	? "海外节点 + 遵义服务器"
																	: r.request_oversea
																		? "海外节点"
																		: "遵义服务器"}{" "}
																· 时长：
																{DURATION_LABELS[r.requested_duration] ??
																	r.requested_duration}{" "}
																· {r.reason}
															</p>
															<div className="mt-2 flex flex-wrap items-center justify-between gap-2">
																<span className="text-[11px] text-muted-foreground">
																	{fmtDateTime(r.created_at)}
																	{r.review_note
																		? ` · 意见：${r.review_note}`
																		: ""}
																</span>
																{r.status === "pending" && (
																	<div className="flex items-center gap-1.5">
																		<Button
																			size="sm"
																			variant="outline"
																			onClick={() => setTab("pending")}
																		>
																			前往审批
																		</Button>
																		<Button
																			size="sm"
																			variant="ghost"
																			loading={cancelMut.isPending}
																			onClick={() =>
																				handleCancelMyRequest(r.id)
																			}
																		>
																			<Undo2 className="size-3" />
																			撤回
																		</Button>
																	</div>
																)}
															</div>
														</div>
													);
												})}
											</div>
										)}
									</div>
								</div>
							</div>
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

				<Dialog open={applyOpen} onOpenChange={setApplyOpen}>
					<DialogContent>
						<DialogTitle>申请访问 / 添加机器</DialogTitle>
						<DialogDescription>
							为本机或名下测试机/服务器提交「公司海外节点」或「遵义服务器」访问申请，提交后进入待审批队列。
						</DialogDescription>
						<form onSubmit={handleSubmitApply} className="mt-4 space-y-4">
							<div className="flex items-start gap-2.5 rounded-xl border border-primary/25 bg-primary/5 p-3 text-xs">
								<UserRound className="mt-0.5 size-4 shrink-0 text-primary" />
								<div className="space-y-0.5">
									<p className="font-medium text-foreground">
										机器归属管理员：{adminDisplayName}
										{me?.email ? ` (${me.email})` : ""}
									</p>
									<p className="text-muted-foreground">
										提交后该机器将自动绑定归属当前管理员名下，并同步反映到「流量分析
										· 按人分析」中。
									</p>
								</div>
							</div>

							<div className="space-y-1.5">
								<div className="flex items-center justify-between gap-2">
									<label
										htmlFor="admin-apply-ip"
										className="font-medium text-sm"
									>
										办公网机器 IP
									</label>
									{detected?.is_office_lan && detected.ip && (
										<button
											type="button"
											onClick={() => setApplyIP(detected.ip)}
											className="text-primary text-xs hover:underline"
										>
											填入本机 IP ({detected.ip})
										</button>
									)}
								</div>
								<Input
									id="admin-apply-ip"
									placeholder="例如 192.168.10.55 或 10.0.1.8"
									value={applyIP}
									onChange={(e) => setApplyIP(e.target.value)}
									required
								/>
							</div>

							<Input
								label="机器名称 / 备注（可选）"
								placeholder="例如 我的工作机 / 贵阳测试服务器"
								value={applyDeviceName}
								onChange={(e) => setApplyDeviceName(e.target.value)}
							/>

							<div className="grid gap-2 text-sm">
								<span className="font-medium">申请权限范围</span>
								<div className="flex flex-wrap gap-4 text-xs">
									<Checkbox
										checked={applyAllowOversea}
										onCheckedChange={setApplyAllowOversea}
										label="公司海外节点"
									/>
									<Checkbox
										checked={applyAllowZunyi}
										onCheckedChange={setApplyAllowZunyi}
										label="遵义服务器"
									/>
								</div>
							</div>

							<div className="grid gap-2 text-sm">
								<span className="font-medium">申请时长</span>
								<div className="flex flex-wrap gap-1.5">
									{APPLY_DURATION_OPTIONS.map((opt) => (
										<Button
											key={opt.value}
											type="button"
											size="sm"
											variant={
												applyDuration === opt.value ? "default" : "outline"
											}
											onClick={() => setApplyDuration(opt.value)}
										>
											{opt.label}
										</Button>
									))}
								</div>
							</div>

							<div className="space-y-2">
								<Textarea
									label="申请用途说明"
									rows={2}
									placeholder="请简要说明需要开通访问权限的用途"
									value={applyReason}
									onChange={(e) => setApplyReason(e.target.value)}
									required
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

							<DialogFooter>
								<Button
									type="button"
									variant="outline"
									onClick={() => setApplyOpen(false)}
								>
									取消
								</Button>
								<Button type="submit" loading={applyMut.isPending}>
									<CheckCircle2 className="size-3.5" />
									提交申请（归属本人）
								</Button>
							</DialogFooter>
						</form>
					</DialogContent>
				</Dialog>
			</Page>
		</div>
	);
}
