import { createFileRoute } from "@tanstack/react-router";
import {
	Ban,
	CheckCircle2,
	Plus,
	RefreshCw,
	ShieldCheck,
	XCircle,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Card } from "@/components/asharca/card";
import { EmptyState } from "@/components/asharca/empty-state";
import { Input } from "@/components/asharca/input";
import { Page, PageHeader } from "@/components/asharca/page";
import { Panel } from "@/components/asharca/panel";
import { StatusBadge } from "@/components/asharca/status-badge";
import {
	Alert,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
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
	today: "当天有效",
	"7d": "7 天",
	permanent: "长期权限",
};

const DURATION_OPTIONS = [
	{ value: "", label: "按申请时长" },
	{ value: "2h", label: "2 小时" },
	{ value: "today", label: "当天有效" },
	{ value: "7d", label: "7 天" },
	{ value: "permanent", label: "长期权限" },
] as const;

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
	const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
	const [reviewDurations, setReviewDurations] = useState<Record<string, string>>(
		{},
	);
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
		revokeMut.mutate(g.id, {
			onSuccess: () => toast.success(`已收回 ${g.device_ip} 授权并从路由器移除`),
			onError: (err) =>
				toast.error(isApiError(err) ? err.message : "收回失败"),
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
			onError: (err) =>
				toast.error(isApiError(err) ? err.message : "同步失败"),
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

				<Alert variant="info" className="mb-5">
					<AlertIcon>
						<ShieldCheck className="size-4" />
					</AlertIcon>
					<AlertContent>
						<AlertTitle>灰度准入控制运行中（OVERSEA-PORTAL-USERS / ZUNYI-SERVER-USERS）</AlertTitle>
						<AlertDescription className="text-xs">
							所有批准/开启状态会按范围分别写入 RouterOS 的{" "}
							<code className="font-mono">OVERSEA-PORTAL-USERS</code>（海外节点）与{" "}
							<code className="font-mono">ZUNYI-SERVER-USERS</code>（遵义服务器）地址列表，仅对已接入灰度防火墙链的测试设备拦截放行，不影响其余办公网段。
						</AlertDescription>
					</AlertContent>
				</Alert>

				{/* KPI Cards */}
				<div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<Card className="p-4">
						<span className="text-xs text-muted-foreground">待审批申请</span>
						<p className="mt-2 font-semibold text-2xl tabular-nums">
							{stats?.pending_count ?? 0}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							历史已处理 {recent.length} 条
						</p>
					</Card>
					<Card className="p-4">
						<span className="text-xs text-muted-foreground">当前开启加速中</span>
						<p className="mt-2 font-semibold text-2xl tabular-nums text-primary">
							{stats?.active_count ?? 0}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							仅未过期且处于开启状态的设备
						</p>
					</Card>
					<Card className="p-4">
						<span className="text-xs text-muted-foreground">累计授权设备</span>
						<p className="mt-2 font-semibold text-2xl tabular-nums">
							{stats?.total_grants ?? 0}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							到期后系统自动从 ROS 列表摘除
						</p>
					</Card>
					<Card className="p-4">
						<span className="text-xs text-muted-foreground">RouterOS 联动状态</span>
						<div className="mt-2 flex items-center gap-2">
							<StatusBadge
								tone={
									!stats?.ros_ready
										? "warning"
										: (stats?.failed_syncs ?? 0) > 0
											? "error"
											: "success"
								}
								label={
									!stats?.ros_ready
										? "未配置 MCP"
										: (stats?.failed_syncs ?? 0) > 0
											? `${stats?.failed_syncs} 条待重试`
											: "MCP 已就绪"
								}
							/>
						</div>
						<p className="mt-1 text-xs text-muted-foreground">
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
								setTab(v as "pending" | "grants" | "audit")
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
							<EmptyState title="加载审批列表失败" />
						) : tab === "pending" ? (
							<div className="space-y-4">
								{pending.length === 0 ? (
									<EmptyState title="当前暂无待审批的海外加速申请" />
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
																<span className="text-xs text-muted-foreground">
																	{r.user_email}
																</span>
															)}
															<Badge tone="info">{r.site}</Badge>
															<span className="font-mono text-xs text-muted-foreground">
																{r.device_ip}
															</span>
															{r.request_oversea && (
																<Badge tone="neutral">申请：海外节点</Badge>
															)}
															{r.request_zunyi_server && (
																<Badge tone="neutral">申请：遵义服务器</Badge>
															)}
														</div>
														<p className="text-xs text-muted-foreground">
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
															<label className="flex cursor-pointer items-center gap-1.5">
																<input
																	type="checkbox"
																	checked={sc.oversea}
																	onChange={(e) =>
																		setReviewScopes((prev) => ({
																			...prev,
																			[r.id]: {
																				...sc,
																				oversea: e.target.checked,
																			},
																		}))
																	}
																	className="size-3.5 accent-primary"
																/>
																<span>批海外节点</span>
															</label>
															<label className="flex cursor-pointer items-center gap-1.5">
																<input
																	type="checkbox"
																	checked={sc.zunyi}
																	onChange={(e) =>
																		setReviewScopes((prev) => ({
																			...prev,
																			[r.id]: {
																				...sc,
																				zunyi: e.target.checked,
																			},
																		}))
																	}
																	className="size-3.5 accent-primary"
																/>
																<span>批遵义服务器</span>
															</label>
														</div>
														<div className="flex flex-wrap items-center gap-2">
															<select
																aria-label="审批授权时长"
																value={reviewDurations[r.id] ?? ""}
																onChange={(e) =>
																	setReviewDurations((prev) => ({
																		...prev,
																		[r.id]: e.target.value,
																	}))
																}
																className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
															>
																{DURATION_OPTIONS.map((opt) => (
																	<option key={opt.value} value={opt.value}>
																		{opt.label}
																	</option>
																))}
															</select>
															<input
																type="text"
																placeholder="可选审批备注"
																value={reviewNotes[r.id] ?? ""}
																onChange={(e) =>
																	setReviewNotes((prev) => ({
																		...prev,
																		[r.id]: e.target.value,
																	}))
																}
																className="h-8 w-44 rounded-lg border border-border bg-background px-2.5 text-xs"
															/>
														</div>
														<div className="flex items-center gap-2">
															<Button
																size="sm"
																variant="outline"
																className="text-danger"
																disabled={reviewMut.isPending}
																onClick={() => handleReview(r, false)}
															>
																<XCircle className="size-3.5" />
																驳回
															</Button>
															<Button
																size="sm"
																loading={reviewMut.isPending}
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
										<h3 className="mb-2 text-xs font-semibold text-muted-foreground">
											近期已处理申请
										</h3>
										<div className="overflow-x-auto rounded-xl border border-border">
											<table className="w-full text-xs">
												<thead>
													<tr className="border-b border-border bg-muted/20 text-left text-muted-foreground">
														<th className="px-3 py-2 font-medium">申请人</th>
														<th className="px-3 py-2 font-medium">设备 IP</th>
														<th className="px-3 py-2 font-medium">站点</th>
														<th className="px-3 py-2 font-medium">申请范围</th>
														<th className="px-3 py-2 font-medium">申请时长</th>
														<th className="px-3 py-2 font-medium">状态</th>
														<th className="px-3 py-2 font-medium">审批人 / 备注</th>
														<th className="px-3 py-2 text-right font-medium">时间</th>
													</tr>
												</thead>
												<tbody className="divide-y divide-border">
													{recent.map((r) => (
														<tr key={r.id}>
															<td className="px-3 py-2 font-medium">
																{r.user_display_name || r.username}
															</td>
															<td className="px-3 py-2 font-mono">{r.device_ip}</td>
															<td className="px-3 py-2">{r.site}</td>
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
								<EmptyState title="暂无已授权设备记录" />
							) : (
								<div className="overflow-x-auto rounded-xl border border-border">
									<table className="w-full text-xs">
										<thead>
											<tr className="border-b border-border bg-muted/20 text-left text-muted-foreground">
												<th className="px-3 py-2 font-medium">归属人</th>
												<th className="px-3 py-2 font-medium">设备 IP</th>
												<th className="px-3 py-2 font-medium">站点 / 路由</th>
												<th className="px-3 py-2 font-medium">授权上限</th>
												<th className="px-3 py-2 font-medium">状态</th>
												<th className="px-3 py-2 font-medium">ROS 同步</th>
												<th className="px-3 py-2 font-medium">会话到期</th>
												<th className="px-3 py-2 text-right font-medium">操作</th>
											</tr>
										</thead>
										<tbody className="divide-y divide-border">
											{grants.map((g) => (
												<tr key={g.id} className="hover:bg-muted/10">
													<td className="px-3 py-2 font-medium">
														{g.user_display_name || g.username || "—"}
													</td>
													<td className="px-3 py-2 font-mono">{g.device_ip}</td>
													<td className="px-3 py-2">
														{g.site} · <span className="font-mono">{g.router_device}</span>
													</td>
													<td className="px-3 py-2">
														{DURATION_LABELS[g.grant_mode] ?? g.grant_mode}
													</td>
													<td className="px-3 py-2">
														{g.revoked ? (
															<Badge tone="danger">已收回</Badge>
														) : (
															<div className="flex flex-wrap gap-1">
																{g.allow_oversea && (
																	<Badge tone={g.enabled ? "success" : "neutral"}>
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
																		遵义：{g.zunyi_server_enabled ? "开启" : "关闭"}
																	</Badge>
																)}
															</div>
														)}
													</td>
													<td className="px-3 py-2">
														{g.ros_synced ? (
															<StatusBadge tone="success" label="已同步" />
														) : (
															<span className="text-danger" title={g.ros_sync_error}>
																{g.ros_sync_error || "待同步"}
															</span>
														)}
													</td>
													<td className="px-3 py-2 tabular-nums text-muted-foreground">
														{fmtDateTime(
															g.session_expires_at ||
																g.zunyi_session_expires_at ||
																g.expires_at,
														)}
													</td>
													<td className="px-3 py-2 text-right">
														<div className="inline-flex flex-wrap items-center justify-end gap-1.5">
															{!g.revoked && (
																<>
																	{g.allow_oversea && (
																		<Button
																			size="sm"
																			variant="outline"
																			disabled={toggleMut.isPending}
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
																			disabled={toggleMut.isPending}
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
																		disabled={revokeMut.isPending}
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
											))}
										</tbody>
									</table>
								</div>
							)
						) : auditLogs.length === 0 ? (
							<EmptyState title="暂无操作审计日志" />
						) : (
							<div className="overflow-x-auto rounded-xl border border-border">
								<table className="w-full text-xs">
									<thead>
										<tr className="border-b border-border bg-muted/20 text-left text-muted-foreground">
											<th className="px-3 py-2 font-medium">时间</th>
											<th className="px-3 py-2 font-medium">操作者</th>
											<th className="px-3 py-2 font-medium">动作</th>
											<th className="px-3 py-2 font-medium">设备 IP / 路由</th>
											<th className="px-3 py-2 font-medium">详情</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-border">
										{auditLogs.map((l) => (
											<tr key={l.id}>
												<td className="px-3 py-2 tabular-nums text-muted-foreground">
													{fmtDateTime(l.created_at)}
												</td>
												<td className="px-3 py-2 font-medium">{l.actor_name}</td>
												<td className="px-3 py-2 font-mono">{l.action}</td>
												<td className="px-3 py-2 font-mono">
													{l.device_ip || "—"}
													{l.router_device ? ` (${l.router_device})` : ""}
												</td>
												<td className="px-3 py-2 text-muted-foreground">
													{l.detail}
												</td>
											</tr>
										))}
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
									<label className="flex cursor-pointer items-center gap-2">
										<input
											type="checkbox"
											checked={grantAllowOversea}
											onChange={(e) => setGrantAllowOversea(e.target.checked)}
											className="size-4 accent-primary"
										/>
										<span>公司海外节点</span>
									</label>
									<label className="flex cursor-pointer items-center gap-2">
										<input
											type="checkbox"
											checked={grantAllowZunyi}
											onChange={(e) => setGrantAllowZunyi(e.target.checked)}
											className="size-4 accent-primary"
										/>
										<span>遵义服务器</span>
									</label>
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
											variant={grantDuration === opt.value ? "default" : "outline"}
											onClick={() => setGrantDuration(opt.value)}
										>
											{opt.label}
										</Button>
									))}
								</div>
							</div>
							<div className="flex items-center justify-between rounded-xl border border-border p-3">
								<div>
									<p className="text-sm font-medium">立即开启海外节点</p>
									<p className="text-xs text-muted-foreground">
										关闭则仅赋予授权资格，员工可在门户自行开启
									</p>
								</div>
								<Switch
									checked={grantEnabled}
									onCheckedChange={setGrantEnabled}
								/>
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
