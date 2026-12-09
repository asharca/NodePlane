import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	CheckCircle2,
	Clock,
	Globe,
	Laptop,
	LogOut,
	Moon,
	Power,
	Shield,
	Sun,
	Undo2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Card } from "@/components/asharca/card";
import { EmptyState } from "@/components/asharca/empty-state";
import { Input } from "@/components/asharca/input";
import { Panel } from "@/components/asharca/panel";
import { StatusBadge } from "@/components/asharca/status-badge";
import { Textarea } from "@/components/asharca/textarea";
import {
	Alert,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import { NodePlaneBrand } from "@/components/nodeplane-brand";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { clearToken } from "@/lib/auth";
import { client, isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { useTheme } from "@/lib/theme";
import {
	useApplyOverseasAccess,
	useAuthConfig,
	useCancelOverseasRequest,
	usePortalMe,
	useToggleOverseasAccess,
} from "@/queries";

export const Route = createFileRoute("/portal")({
	component: PortalScreen,
});

const DURATION_OPTIONS = [
	{ value: "2h", label: "2 小时" },
	{ value: "today", label: "当天有效" },
	{ value: "7d", label: "7 天" },
	{ value: "permanent", label: "长期权限" },
] as const;

const TOGGLE_DURATION_OPTIONS = [
	{ value: "2h", label: "2 小时" },
	{ value: "today", label: "今天有效" },
	{ value: "permanent", label: "按授权上限保持" },
] as const;

const GRANT_ORDER: Record<string, number> = {
	"2h": 1,
	today: 2,
	"7d": 3,
	permanent: 4,
};

const DURATION_LABELS: Record<string, string> = {
	"2h": "2 小时",
	today: "当天有效",
	"7d": "7 天",
	permanent: "长期权限",
};

const REQUEST_STATUS_MAP: Record<
	string,
	{ label: string; tone: "warning" | "success" | "danger" | "neutral" }
> = {
	pending: { label: "待审批", tone: "warning" },
	approved: { label: "已批准", tone: "success" },
	rejected: { label: "已驳回", tone: "danger" },
	cancelled: { label: "已撤回", tone: "neutral" },
};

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

export function PortalScreen() {
	const navigate = useNavigate();
	const qc = useQueryClient();
	const { theme, toggle: toggleTheme } = useTheme();
	const { data: authConfig } = useAuthConfig();
	const portalQuery = usePortalMe();
	const applyMut = useApplyOverseasAccess();
	const toggleMut = useToggleOverseasAccess();
	const cancelMut = useCancelOverseasRequest();

	const data = portalQuery.data;
	const detected = data?.detected_device;
	const currentGrant = data?.current_grant ?? null;
	const pendingReq = data?.pending_request ?? null;
	const myGrants = Array.isArray(data?.my_grants) ? data.my_grants : [];
	const myRequests = Array.isArray(data?.my_requests) ? data.my_requests : [];

	const [deviceIP, setDeviceIP] = useState("");
	const [applyDuration, setApplyDuration] = useState("today");
	const [reason, setReason] = useState("");
	const [toggleDuration, setToggleDuration] = useState("today");

	useEffect(() => {
		if (detected?.is_office_lan && detected.ip && !deviceIP) {
			setDeviceIP(detected.ip);
		}
	}, [detected?.is_office_lan, detected?.ip, deviceIP]);

	useEffect(() => {
		if (currentGrant?.grant_mode) {
			const maxOrder = GRANT_ORDER[currentGrant.grant_mode] ?? 2;
			if (maxOrder <= 1) setToggleDuration("2h");
			else if (maxOrder === 2) setToggleDuration("today");
			else setToggleDuration("today");
		}
	}, [currentGrant?.grant_mode]);

	async function handleLogout() {
		let logoutUrl = "";
		if (authConfig?.oidc_enabled && typeof window !== "undefined") {
			try {
				const res = await client.auth.GetLogoutURL({
					Origin: window.location.origin,
				});
				logoutUrl = res.logout_url || "";
			} catch {
				// Best-effort RP logout redirect.
			}
		}
		clearToken();
		qc.clear();
		if (logoutUrl) {
			window.location.href = logoutUrl;
			return;
		}
		void navigate({ to: "/login" });
	}

	function handleApply(e: React.FormEvent) {
		e.preventDefault();
		const targetIP = (deviceIP || detected?.ip || "").trim();
		if (!targetIP) {
			toast.error("请填写您的办公网设备 IP");
			return;
		}
		if (!reason.trim()) {
			toast.error("请填写申请用途说明");
			return;
		}
		applyMut.mutate(
			{
				device_ip: targetIP,
				duration: applyDuration,
				reason: reason.trim(),
			},
			{
				onSuccess: () => {
					toast.success("已提交开通申请，请等待管理员审批");
					setReason("");
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "提交申请失败");
				},
			},
		);
	}

	function handleToggle(grant: gateway.OverseaAccessGrant, nextEnabled: boolean, dur?: string) {
		toggleMut.mutate(
			{
				device_ip: grant.device_ip,
				enabled: nextEnabled,
				duration: nextEnabled ? (dur || toggleDuration) : "",
			},
			{
				onSuccess: (updated) => {
					toast.success(
						updated.enabled
							? `已为 ${updated.device_ip} 开启公司海外节点`
							: `已将 ${updated.device_ip} 切回仅国内直连`,
					);
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "切换失败");
				},
			},
		);
	}

	function handleCancel(reqID: string) {
		cancelMut.mutate(reqID, {
			onSuccess: () => toast.success("已撤回申请"),
			onError: (err) =>
				toast.error(isApiError(err) ? err.message : "撤回失败"),
		});
	}

	function isGrantExpired(grant?: gateway.OverseaAccessGrant | null): boolean {
		if (!grant?.expires_at) return false;
		const ms = Date.parse(grant.expires_at);
		return Number.isFinite(ms) && ms <= Date.now();
	}

	const currentGrantExpired = isGrantExpired(currentGrant);
	const canToggleCurrentGrant = Boolean(
		currentGrant && !currentGrant.revoked && !currentGrantExpired,
	);
	const isGrantActive = Boolean(canToggleCurrentGrant && currentGrant?.enabled);
	const allowedToggleOptions = TOGGLE_DURATION_OPTIONS.filter((opt) => {
		const maxOrder = GRANT_ORDER[currentGrant?.grant_mode ?? "today"] ?? 2;
		const optOrder = GRANT_ORDER[opt.value] ?? 2;
		return optOrder <= maxOrder;
	});

	return (
		<div className="min-h-dvh bg-[var(--workspace-shell-background)]">
			<header className="border-b border-border/70 bg-background/80 backdrop-blur-sm">
				<div className="mx-auto flex h-16 max-w-4xl items-center justify-between gap-3 px-4 sm:px-6">
					<div className="flex items-center gap-3 min-w-0">
						<NodePlaneBrand />
						<span className="hidden text-xs text-muted-foreground sm:inline">
							公司网络自助门户
						</span>
					</div>
					<div className="flex items-center gap-2">
						{data?.user && (
							<span className="hidden text-xs text-muted-foreground sm:inline">
								{data.user.display_name || data.user.username}
								{data.user.email ? ` (${data.user.email})` : ""}
							</span>
						)}
						{data?.user.role === "admin" && (
							<Link to="/">
								<Button variant="outline" size="sm">
									<Shield className="size-3.5" />
									管理后台
								</Button>
							</Link>
						)}
						<Button
							variant="ghost"
							size="icon"
							aria-label={
								theme === "dark" ? "切换到浅色模式" : "切换到深色模式"
							}
							onClick={toggleTheme}
						>
							{theme === "dark" ? (
								<Sun className="size-4" />
							) : (
								<Moon className="size-4" />
							)}
						</Button>
						<Button variant="ghost" size="sm" onClick={handleLogout}>
							<LogOut className="size-3.5" />
							退出
						</Button>
					</div>
				</div>
			</header>

			<main className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
				{portalQuery.isLoading ? (
					<div className="space-y-4">
						<Skeleton className="h-44 w-full rounded-2xl" />
						<Skeleton className="h-56 w-full rounded-2xl" />
					</div>
				) : portalQuery.isError || !data ? (
					<Card className="p-6">
						<EmptyState title="加载门户状态失败，请刷新重试" />
					</Card>
				) : (
					<>
						{/* Hero Card: Current Device & Action */}
						<Card className="p-6">
							<div className="flex flex-wrap items-start justify-between gap-4 border-b border-border/70 pb-5">
								<div className="flex items-start gap-3">
									<div className="grid size-11 shrink-0 place-items-center rounded-xl border border-border bg-muted/40">
										<Laptop className="size-5 text-primary" />
									</div>
									<div>
										<div className="flex flex-wrap items-center gap-2">
											<h1 className="text-lg font-semibold">
												{detected?.device_name ||
													(detected?.ip ? `当前设备 (${detected.ip})` : "当前访问设备")}
											</h1>
											{detected?.site && (
												<Badge tone="info">{detected.site}</Badge>
											)}
										</div>
										<p className="mt-1 font-mono text-xs text-muted-foreground">
											{detected?.is_office_lan
												? `自动识别内网 IP：${detected.ip}`
												: detected?.ip
													? `当前请求来源 IP：${detected.ip}（非办公网直连段，可手动填写设备 IP 申请）`
													: "未识别到办公网设备 IP，可在下方手动填写设备 IP 申请"}
										</p>
									</div>
								</div>

								<div>
									{isGrantActive ? (
										<StatusBadge
											tone="success"
											label="已开启公司海外节点"
										/>
									) : pendingReq ? (
										<StatusBadge tone="warning" label="申请审批中" />
									) : currentGrant?.revoked ? (
										<StatusBadge
											tone="error"
											label="授权已收回（仅国内直连）"
										/>
									) : currentGrantExpired ? (
										<StatusBadge
											tone="neutral"
											label="授权已过期（仅国内直连）"
										/>
									) : currentGrant ? (
										<StatusBadge
											tone="neutral"
											label="当前仅国内直连（个人节点不拦截）"
										/>
									) : (
										<StatusBadge
											tone="neutral"
											label="仅国内直连（个人节点不拦截）"
										/>
									)}
								</div>
							</div>

							{/* State-driven body */}
							<div className="mt-5">
								{canToggleCurrentGrant && currentGrant ? (
									<div className="space-y-4">
										<div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-muted/20 p-4">
											<div className="space-y-1">
												<div className="flex items-center gap-2 text-sm font-medium">
													<Globe className="size-4 text-primary" />
													{isGrantActive
														? "公司海外节点已启用"
														: "当前已切回国内直连（公司海外通道已暂停）"}
												</div>
												<p className="text-xs text-muted-foreground">
													授权上限：
													{DURATION_LABELS[currentGrant.grant_mode] ??
														currentGrant.grant_mode}
													{currentGrant.expires_at
														? ` · 授权截止 ${fmtDateTime(currentGrant.expires_at)}`
														: ""}
												</p>
												{isGrantActive && (
													<p className="text-xs text-primary">
														<Clock className="mr-1 inline size-3.5" />
														{fmtRemaining(currentGrant.session_expires_at)}
														{currentGrant.session_expires_at
															? `（将于 ${fmtDateTime(currentGrant.session_expires_at)} 自动切回国内直连）`
															: ""}
													</p>
												)}
												{!currentGrant.ros_synced &&
													currentGrant.ros_sync_error && (
														<p className="text-xs text-danger">
															路由器同步异常：{currentGrant.ros_sync_error}
														</p>
													)}
											</div>

											<div className="flex flex-wrap items-center gap-2">
												{!isGrantActive &&
													allowedToggleOptions.length > 0 && (
														<div className="flex items-center gap-1 rounded-xl border border-border bg-background p-1">
															{allowedToggleOptions.map((opt) => (
																<button
																	key={opt.value}
																	type="button"
																	onClick={() => setToggleDuration(opt.value)}
																	className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
																		toggleDuration === opt.value
																			? "bg-primary text-primary-foreground"
																			: "text-muted-foreground hover:text-foreground"
																	}`}
																>
																	{opt.label}
																</button>
															))}
														</div>
													)}
												<Button
													size="lg"
													variant={isGrantActive ? "outline" : "default"}
													loading={toggleMut.isPending}
													onClick={() =>
														handleToggle(currentGrant, !isGrantActive)
													}
												>
													<Power className="size-4" />
													{isGrantActive
														? "切回仅国内直连"
														: "开启公司海外节点"}
												</Button>
											</div>
										</div>
										<p className="text-xs text-muted-foreground">
											提示：日常仅访问国内网站或使用自备个人代理时，保持「仅国内直连」即可，公司网络不会拦截任何自用节点。
										</p>
									</div>
								) : pendingReq ? (
									<Alert variant="warning">
										<AlertIcon>
											<Clock className="size-4" />
										</AlertIcon>
										<AlertContent>
											<AlertTitle>开通申请审批中</AlertTitle>
											<AlertDescription className="mt-1 space-y-1 text-xs">
												<p>
													申请设备：<span className="font-mono">{pendingReq.device_ip}</span>
													（{pendingReq.site}） · 申请时长：
													{DURATION_LABELS[pendingReq.requested_duration] ??
														pendingReq.requested_duration}
												</p>
												<p>申请用途：{pendingReq.reason}</p>
												<p className="text-muted-foreground">
													提交时间：{fmtDateTime(pendingReq.created_at)}
												</p>
												<div className="pt-2">
													<Button
														size="sm"
														variant="outline"
														loading={cancelMut.isPending}
														onClick={() => handleCancel(pendingReq.id)}
													>
														<Undo2 className="size-3.5" />
														撤回申请
													</Button>
												</div>
											</AlertDescription>
										</AlertContent>
									</Alert>
								) : (
									<form onSubmit={handleApply} className="space-y-4">
										{currentGrant && (currentGrant.revoked || currentGrantExpired) && (
											<Alert variant={currentGrant.revoked ? "destructive" : "warning"}>
												<AlertIcon />
												<AlertContent>
													<AlertTitle>
														{currentGrant.revoked
															? "该设备原有海外访问授权已被管理员收回"
															: "该设备原有海外访问授权已过期"}
													</AlertTitle>
													<AlertDescription className="text-xs">
														当前已恢复为仅国内直连（个人自备节点不受影响）。如需继续使用公司海外节点，请在下方重新提交开通申请。
													</AlertDescription>
												</AlertContent>
											</Alert>
										)}
										{!detected?.is_office_lan && (
											<Alert variant="info">
												<AlertIcon />
												<AlertContent>
													<AlertTitle>未自动匹配到办公网内网 IP</AlertTitle>
													<AlertDescription className="text-xs">
														如果您当前处于贵阳（192.168.10/11/20.x）或遵义（10.0.1/10/200.x）办公网内，请在下方输入本机内网 IP 提交申请。
													</AlertDescription>
												</AlertContent>
											</Alert>
										)}

										<div className="grid gap-4 sm:grid-cols-2">
											<Input
												label="申请开通的办公设备 IP"
												value={deviceIP}
												placeholder="例如 192.168.10.55 或 10.0.1.8"
												onChange={(e) => setDeviceIP(e.target.value)}
												required
											/>
											<div className="grid gap-2 text-sm">
												<span className="font-medium leading-5">
													申请使用时长
												</span>
												<div className="flex flex-wrap items-center gap-1.5">
													{DURATION_OPTIONS.map((opt) => (
														<Button
															key={opt.value}
															type="button"
															size="sm"
															variant={
																applyDuration === opt.value
																	? "default"
																	: "outline"
															}
															onClick={() => setApplyDuration(opt.value)}
														>
															{opt.label}
														</Button>
													))}
												</div>
											</div>
										</div>

										<Textarea
											label="申请用途说明"
											rows={2}
											value={reason}
											placeholder="请简要说明需要访问公司海外节点的原因（如查阅海外技术文档、GitHub、AI 工具等）"
											onChange={(e) => setReason(e.target.value)}
											required
										/>

										<div className="flex flex-wrap items-center justify-between gap-3">
											<p className="text-xs text-muted-foreground">
												审批通过后，您可以随时在本页一键开启或切回仅国内直连；个人自备节点不受影响。
											</p>
											<Button
												type="submit"
												loading={applyMut.isPending}
											>
												<CheckCircle2 className="size-4" />
												提交开通申请
											</Button>
										</div>
									</form>
								)}
							</div>
						</Card>

						{/* My Devices & Requests */}
						<div className="grid gap-6 md:grid-cols-2">
							<Panel
								title="我名下已授权的设备"
								description="批准后的设备可在此随时切换国内直连或公司海外节点。"
							>
								{myGrants.length === 0 ? (
									<EmptyState title="暂无已授权设备" />
								) : (
									<div className="space-y-2.5">
										{myGrants.map((g) => {
											const gExpired = isGrantExpired(g);
											const canToggleRow = !g.revoked && !gExpired;
											return (
											<div
												key={g.id}
												className="flex items-center justify-between gap-3 rounded-xl border border-border p-3"
											>
												<div className="min-w-0">
													<div className="flex items-center gap-1.5">
														<span className="font-mono text-sm font-medium">
															{g.device_ip}
														</span>
														{g.site && (
															<Badge tone="neutral">{g.site}</Badge>
														)}
														{g.revoked ? (
															<Badge tone="danger">已收回</Badge>
														) : gExpired ? (
															<Badge tone="neutral">已过期</Badge>
														) : g.enabled ? (
															<Badge tone="success">已开启</Badge>
														) : (
															<Badge tone="neutral">国内直连</Badge>
														)}
													</div>
													<p className="mt-1 text-xs text-muted-foreground">
														权限：{DURATION_LABELS[g.grant_mode] ?? g.grant_mode}
														{gExpired
															? " · 授权已过期"
															: g.enabled && g.session_expires_at
																? ` · ${fmtRemaining(g.session_expires_at)}`
																: ""}
													</p>
												</div>
												{!g.revoked && (
													<Button
														size="sm"
														variant={g.enabled && !gExpired ? "outline" : "default"}
														disabled={toggleMut.isPending || !canToggleRow}
														onClick={() =>
															handleToggle(
																g,
																!g.enabled,
																g.grant_mode === "permanent"
																	? "today"
																	: g.grant_mode,
															)
														}
													>
														{gExpired ? "已过期" : g.enabled ? "关闭" : "开启"}
													</Button>
												)}
											</div>
											);
										})}
									</div>
								)}
							</Panel>

							<Panel
								title="我的历史申请记录"
								description="显示最近的申请审批进度与管理员备注。"
							>
								{myRequests.length === 0 ? (
									<EmptyState title="暂无申请记录" />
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
													<div className="flex items-center justify-between gap-2">
														<span className="font-mono font-medium">
															{r.device_ip} ({r.site || "未知站点"})
														</span>
														<Badge tone={st.tone}>{st.label}</Badge>
													</div>
													<p className="mt-1 text-muted-foreground">
														时长：{DURATION_LABELS[r.requested_duration] ?? r.requested_duration} · {r.reason}
													</p>
													{r.review_note && (
														<p className="mt-1 text-foreground">
															审批意见：{r.review_note}
														</p>
													)}
													<p className="mt-1 text-[11px] text-muted-foreground">
														{fmtDateTime(r.created_at)}
													</p>
												</div>
											);
										})}
									</div>
								)}
							</Panel>
						</div>
					</>
				)}
			</main>
		</div>
	);
}
