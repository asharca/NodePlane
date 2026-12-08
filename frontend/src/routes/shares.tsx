import { createFileRoute } from "@tanstack/react-router";
import {
	Copy,
	History,
	KeyRound,
	MoreHorizontal,
	Pencil,
	Plus,
	RefreshCw,
	Route as RouteIcon,
	SlidersHorizontal,
	Trash2,
	Users,
	X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Card } from "@/components/asharca/card";
import { EmptyState } from "@/components/asharca/empty-state";
import { IconButton } from "@/components/asharca/icon-button";
import { Page, PageHeader } from "@/components/asharca/page";
import { Panel } from "@/components/asharca/panel";
import { StatusBadge } from "@/components/asharca/status-badge";
import { RelayEntryDrawer } from "@/components/gateway/relay-entry-drawer";
import { ShareEditorDrawer } from "@/components/gateway/share-editor-drawer";
import {
	Alert,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import { Drawer } from "@/components/motion/drawer";
import { Table, type TableColumn } from "@/components/motion/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import type { gateway, subscription } from "@/lib/client.gen";
import {
	useDeleteRelayEntry,
	useDeleteUserShare,
	useGatewayRelayEntries,
	useGatewayShares,
	useRotateUserShareToken,
	useSubscriptions,
	useSyncCelerityUsers,
	useUserShareLogs,
} from "@/queries";

export const Route = createFileRoute("/shares")({
	component: SharesPage,
});

const EMPTY_RELAYS: gateway.RelayEntryItem[] = [];
const EMPTY_SHARES: gateway.UserShareItem[] = [];
const EMPTY_SUBS: subscription.Subscription[] = [];
const EMPTY_LOGS: gateway.SharePullLogItem[] = [];

function formatTime(iso: string) {
	if (!iso) return "尚未拉取";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "—";
	return d.toLocaleString("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	});
}

function summarizeAssignment(s: gateway.UserShareItem): {
	text: string;
	unassigned: boolean;
} {
	if (s.selected_nodes.length > 0) {
		return {
			text: `已指定 ${s.selected_nodes.length} 个具体节点`,
			unassigned: false,
		};
	}
	const parts: string[] = [];
	if (s.include_subs.length > 0) {
		parts.push(`订阅: ${s.include_subs.join(", ")}`);
	}
	if (s.countries.length > 0) {
		parts.push(`地区: ${s.countries.join(", ")}`);
	}
	if (s.platforms.length > 0) {
		parts.push(`解锁: ${s.platforms.join(", ")}`);
	}
	if (parts.length > 0) {
		return { text: parts.join(" · "), unassigned: false };
	}
	if (s.allow_all_nodes) {
		return { text: "全部可用海外节点", unassigned: false };
	}
	return { text: "未分配海外节点（仅保留原入口）", unassigned: true };
}

function SharesPage() {
	const [tab, setTab] = useState<"users" | "relays">("users");
	const [origin, setOrigin] = useState("");
	const [relayDrawerOpen, setRelayDrawerOpen] = useState(false);
	const [editingRelay, setEditingRelay] =
		useState<gateway.RelayEntryItem | null>(null);
	const [deletingRelay, setDeletingRelay] =
		useState<gateway.RelayEntryItem | null>(null);

	const [shareDrawerOpen, setShareDrawerOpen] = useState(false);
	const [editingShare, setEditingShare] =
		useState<gateway.UserShareItem | null>(null);
	const [deletingShare, setDeletingShare] =
		useState<gateway.UserShareItem | null>(null);
	const [logsShare, setLogsShare] = useState<gateway.UserShareItem | null>(null);

	useEffect(() => {
		setOrigin(window.location.origin);
	}, []);

	const relaysQuery = useGatewayRelayEntries();
	const sharesQuery = useGatewayShares();
	const subsQuery = useSubscriptions();
	const logsQuery = useUserShareLogs(logsShare?.id ?? null);

	const syncCelerityMut = useSyncCelerityUsers();
	const deleteRelayMut = useDeleteRelayEntry();
	const deleteShareMut = useDeleteUserShare();
	const rotateTokenMut = useRotateUserShareToken();

	const relays = relaysQuery.data?.entries ?? EMPTY_RELAYS;
	const shares = sharesQuery.data?.shares ?? EMPTY_SHARES;
	const celerityConfigured = sharesQuery.data?.celerity_configured ?? false;
	const celeritySubBase = sharesQuery.data?.celerity_sub_base_url ?? "";
	const subscriptions = subsQuery.data?.subscriptions ?? EMPTY_SUBS;
	const shareLogs = logsQuery.data?.logs ?? EMPTY_LOGS;

	const resolveShareURL = (
		share: gateway.UserShareItem,
		target?: "mihomo" | "clash-raw" | "base64",
	) => {
		const isCelerity =
			share.external_source === "celerity" && Boolean(celeritySubBase);
		const base = isCelerity
			? `${celeritySubBase}/${share.token}`
			: `${origin || ""}/api/gateway/sub/${share.token}`;
		if (!target || target === "mihomo") return base;
		return `${base}?target=${target}`;
	};

	const copyShareURL = async (
		share: gateway.UserShareItem,
		target?: "mihomo" | "clash-raw" | "base64",
	) => {
		const url = resolveShareURL(share, target);
		try {
			await navigator.clipboard.writeText(url);
			toast.success(`已复制「${share.name}」的订阅链接`);
		} catch {
			toast.error("剪贴板写入失败，请检查浏览器权限");
		}
	};

	const handleSyncCelerity = () => {
		syncCelerityMut.mutate(undefined, {
			onSuccess: (res) => {
				toast.success(
					`已从 Celerity 同步 ${res.relay_synced} 个入口、${res.total_users} 个用户（新增 ${res.users_created} / 更新 ${res.users_updated}）`,
				);
			},
			onError: (err) => {
				toast.error(isApiError(err) ? err.message : "同步 Celerity 失败");
			},
		});
	};

	const handleRotateToken = (share: gateway.UserShareItem) => {
		rotateTokenMut.mutate(share.id, {
			onSuccess: () => {
				toast.success(`已重置「${share.name}」的订阅令牌，旧链接已失效`);
			},
			onError: (err) => {
				toast.error(isApiError(err) ? err.message : "重置令牌失败");
			},
		});
	};

	const shareColumns: TableColumn<gateway.UserShareItem>[] = [
		{
			key: "name",
			header: "用户",
			width: "210px",
			cell: (s) => {
				const expired =
					Boolean(s.expires_at) && new Date(s.expires_at).getTime() < Date.now();
				return (
					<div className="min-w-0 space-y-1">
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="truncate font-medium">{s.name}</span>
							{s.external_source === "celerity" && (
								<Badge tone="info" className="text-[10px]">
									Celerity
								</Badge>
							)}
						</div>
						<div className="flex items-center gap-1.5">
							{!s.enabled ? (
								<StatusBadge tone="neutral" label="已停用" />
							) : expired ? (
								<StatusBadge tone="warning" label="已过期" />
							) : (
								<StatusBadge tone="success" label="启用中" />
							)}
						</div>
					</div>
				);
			},
		},
		{
			key: "assignment",
			header: "已分配海外节点",
			width: "280px",
			cell: (s) => {
				const summary = summarizeAssignment(s);
				return (
					<div className="min-w-0 space-y-1">
						<p
							className={`truncate text-sm ${
								summary.unassigned
									? "text-muted-foreground"
									: "font-medium text-foreground"
							}`}
						>
							{summary.text}
						</p>
						<div className="flex flex-wrap items-center gap-1.5">
							<Badge tone={s.relay_mode === "relay" ? "info" : "neutral"}>
								{s.relay_mode === "relay" ? "遵义中转" : "直连出海"}
							</Badge>
							{s.route_lan_via_relay && (
								<Badge tone="neutral">公司内网</Badge>
							)}
						</div>
					</div>
				);
			},
		},
		{
			key: "link",
			header: "订阅链接",
			width: "290px",
			cell: (s) => {
				const url = resolveShareURL(s);
				return (
					<div className="min-w-0 space-y-1">
						<div className="flex items-center gap-1.5">
							<span
								className="truncate font-mono text-xs text-muted-foreground"
								title={url}
							>
								{url}
							</span>
							<IconButton
								label={`复制 ${s.name} 订阅链接`}
								icon={<Copy className="size-3.5" />}
								onClick={() => void copyShareURL(s)}
							/>
						</div>
						<p className="text-[11px] text-muted-foreground">
							{s.pull_count > 0
								? `已拉取 ${s.pull_count} 次 · ${formatTime(s.last_pulled_at)}`
								: "等待客户端首次导入/刷新"}
						</p>
					</div>
				);
			},
		},
		{
			key: "actions",
			header: "操作",
			align: "right",
			width: "160px",
			cell: (s) => (
				<div className="flex items-center justify-end gap-1.5">
					<Button
						size="sm"
						variant="outline"
						className="h-7 gap-1 px-2.5 text-xs"
						onClick={() => {
							setEditingShare(s);
							setShareDrawerOpen(true);
						}}
					>
						<SlidersHorizontal className="size-3" />
						分配节点
					</Button>
					<DropdownMenu>
						<DropdownMenuTrigger
							aria-label={`更多操作 ${s.name}`}
							className="inline-flex size-7 items-center justify-center rounded-md border border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
						>
							<MoreHorizontal className="size-3.5" />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuItem onClick={() => void copyShareURL(s, "mihomo")}>
								<Copy className="mr-2 size-3.5" />
								复制 Mihomo 配置链接
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={() => void copyShareURL(s, "clash-raw")}
							>
								<Copy className="mr-2 size-3.5" />
								复制 Clash 节点池链接
							</DropdownMenuItem>
							<DropdownMenuItem onClick={() => void copyShareURL(s, "base64")}>
								<Copy className="mr-2 size-3.5" />
								复制 Base64 链接
							</DropdownMenuItem>
							<DropdownMenuItem onClick={() => setLogsShare(s)}>
								<History className="mr-2 size-3.5" />
								查看拉取记录
							</DropdownMenuItem>
							<DropdownMenuItem onClick={() => handleRotateToken(s)}>
								<KeyRound className="mr-2 size-3.5" />
								重置链接令牌
							</DropdownMenuItem>
							<DropdownMenuItem
								className="text-destructive focus:text-destructive"
								onClick={() => setDeletingShare(s)}
							>
								<Trash2 className="mr-2 size-3.5" />
								删除用户
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			),
		},
	];

	return (
		<Page>
			<PageHeader
				title="用户与节点分配"
				description="直接同步 oversea.rhzy.ai/panel 现有用户并保留原订阅链接不变，在这里按用户勾选下发的海外节点。"
				actions={
					<div className="flex items-center gap-2">
						{celerityConfigured && (
							<Button
								variant="outline"
								loading={syncCelerityMut.isPending}
								onClick={handleSyncCelerity}
							>
								<RefreshCw className="mr-1.5 size-3.5" />
								从 Celerity 同步
							</Button>
						)}
						<Button
							onClick={() => {
								setEditingShare(null);
								setShareDrawerOpen(true);
							}}
						>
							<Plus className="mr-1.5 size-3.5" />
							新建用户
						</Button>
					</div>
				}
			/>

			<Tabs value={tab} onValueChange={(v) => setTab(v as "users" | "relays")}>
				<TabsList className="mb-4">
					<TabsTrigger value="users">
						<Users className="mr-1.5 size-3.5" />
						用户分配 ({shares.length})
					</TabsTrigger>
					<TabsTrigger value="relays">
						<RouteIcon className="mr-1.5 size-3.5" />
						中转入口 ({relays.length})
					</TabsTrigger>
				</TabsList>

				<TabsContent value="users" className="space-y-4">
					{!celerityConfigured && (
						<Alert variant="info">
							<AlertIcon>
								<Users className="size-4" />
							</AlertIcon>
							<AlertContent>
								<AlertTitle>未检测到 Celerity 同步配置</AlertTitle>
								<AlertDescription>
									配置环境变量 `CELERITY_API_URL` 与 `CELERITY_API_KEY` 后，可一键同步 `oversea.rhzy.ai/panel` 现有用户并沿用原订阅链接。
								</AlertDescription>
							</AlertContent>
						</Alert>
					)}

					<Panel
						title="用户列表"
						description="Clash / Mihomo 与 Shadowrocket 客户端会自动识别各自适配格式；用户原 oversea 订阅链接无需修改。"
					>
						{sharesQuery.isLoading ? (
							<Skeleton className="h-56 w-full" />
						) : shares.length === 0 ? (
							<EmptyState
								icon={<Users className="size-6" />}
								title="暂无用户记录"
								description="点击右上角「从 Celerity 同步」导入现有用户，或点击「新建用户」手动创建。"
							/>
						) : (
							<Table
								columns={shareColumns}
								data={shares}
								getRowId={(row) => row.id}
								height={520}
								rowHeight={68}
							/>
						)}
					</Panel>
				</TabsContent>

				<TabsContent value="relays">
					<Panel
						title="遵义中转入口池"
						description="通常由 Celerity 自动同步维护；需要补充自定义入口时可手动添加。"
						actions={
							<Button
								size="sm"
								variant="outline"
								onClick={() => {
									setEditingRelay(null);
									setRelayDrawerOpen(true);
								}}
							>
								<Plus className="mr-1 size-3.5" />
								新增入口
							</Button>
						}
					>
						{relaysQuery.isLoading ? (
							<Skeleton className="h-32 w-full" />
						) : relays.length === 0 ? (
							<EmptyState
								icon={<RouteIcon className="size-6" />}
								title="暂无中转入口"
								description="可点击「从 Celerity 同步」自动导入 10.0.10.2 节点，或手动添加。"
							/>
						) : (
							<div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
								{relays.map((r) => (
									<Card
										key={r.id}
										className="flex flex-col justify-between gap-2.5 p-3.5"
									>
										<div className="flex items-start justify-between gap-2">
											<div className="min-w-0">
												<div className="flex items-center gap-1.5">
													<span className="truncate font-medium">{r.name}</span>
													<Badge tone="neutral">{r.protocol}</Badge>
												</div>
												<p className="mt-1 truncate font-mono text-xs text-muted-foreground">
													{r.server}:{r.port}
												</p>
												{r.sni && (
													<p className="truncate text-[11px] text-muted-foreground">
														SNI: {r.sni}
													</p>
												)}
											</div>
											<StatusBadge
												tone={r.enabled ? "success" : "neutral"}
												label={r.enabled ? "启用" : "停用"}
											/>
										</div>
										<div className="flex items-center justify-end gap-1 border-t border-border/60 pt-2">
											<IconButton
												label={`编辑 ${r.name}`}
												icon={<Pencil className="size-3.5" />}
												onClick={() => {
													setEditingRelay(r);
													setRelayDrawerOpen(true);
												}}
											/>
											<IconButton
												label={`删除 ${r.name}`}
												icon={<Trash2 className="size-3.5 text-destructive" />}
												onClick={() => setDeletingRelay(r)}
											/>
										</div>
									</Card>
								))}
							</div>
						)}
					</Panel>
				</TabsContent>
			</Tabs>

			<RelayEntryDrawer
				open={relayDrawerOpen}
				onOpenChange={setRelayDrawerOpen}
				entry={editingRelay}
			/>

			<ShareEditorDrawer
				open={shareDrawerOpen}
				onOpenChange={setShareDrawerOpen}
				share={editingShare}
				relays={relays}
				subscriptions={subscriptions}
			/>

			<Drawer
				open={Boolean(logsShare)}
				onOpenChange={(v) => {
					if (!v) setLogsShare(null);
				}}
				ariaLabel="订阅拉取审计日志"
				className="w-[460px] max-w-[94vw]"
			>
				<div className="flex items-center justify-between border-b border-border px-5 py-4">
					<div>
						<h2 className="text-base font-semibold">
							拉取记录 · {logsShare?.name}
						</h2>
						<p className="mt-0.5 text-xs text-muted-foreground">
							最近 50 次客户端刷新订阅历史
						</p>
					</div>
					<IconButton
						label="关闭"
						icon={<X className="size-4" />}
						onClick={() => setLogsShare(null)}
					/>
				</div>
				<div className="flex-1 overflow-y-auto p-4">
					{logsQuery.isLoading ? (
						<Skeleton className="h-32 w-full" />
					) : shareLogs.length === 0 ? (
						<EmptyState
							title="暂无拉取记录"
							description="客户端刷新订阅后会记录来源 IP、客户端 UA 与下发节点数。"
						/>
					) : (
						<div className="space-y-2">
							{shareLogs.map((log) => (
								<div
									key={log.id}
									className="rounded-lg border border-border/70 p-2.5 text-xs"
								>
									<div className="flex items-center justify-between">
										<span className="font-mono font-medium">
											{log.client_ip || "unknown"}
										</span>
										<span className="text-muted-foreground">
											{formatTime(log.pulled_at)}
										</span>
									</div>
									<p className="mt-1 text-muted-foreground">
										格式: {log.target} · 下发节点: {log.node_count}
									</p>
									{log.user_agent && (
										<p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
											{log.user_agent}
										</p>
									)}
								</div>
							))}
						</div>
					)}
				</div>
			</Drawer>

			<ConfirmDialog
				open={Boolean(deletingRelay)}
				onOpenChange={(v) => {
					if (!v) setDeletingRelay(null);
				}}
				title="删除中转入口"
				description={`确定要删除中转入口「${deletingRelay?.name ?? ""}」吗？`}
				confirmLabel="删除"
				pending={deleteRelayMut.isPending}
				onConfirm={() => {
					if (!deletingRelay) return;
					deleteRelayMut.mutate(deletingRelay.id, {
						onSuccess: () => {
							toast.success(`已删除入口「${deletingRelay.name}」`);
							setDeletingRelay(null);
						},
						onError: (err) => {
							toast.error(isApiError(err) ? err.message : "删除入口失败");
						},
					});
				}}
			/>

			<ConfirmDialog
				open={Boolean(deletingShare)}
				onOpenChange={(v) => {
					if (!v) setDeletingShare(null);
				}}
				title="删除用户"
				description={`确定要删除「${deletingShare?.name ?? ""}」吗？（仅从 NodePlane 移除，不会删除 Celerity 原账号）`}
				confirmLabel="删除"
				pending={deleteShareMut.isPending}
				onConfirm={() => {
					if (!deletingShare) return;
					deleteShareMut.mutate(deletingShare.id, {
						onSuccess: () => {
							toast.success(`已删除「${deletingShare.name}」`);
							setDeletingShare(null);
						},
						onError: (err) => {
							toast.error(isApiError(err) ? err.message : "删除失败");
						},
					});
				}}
			/>
		</Page>
	);
}
