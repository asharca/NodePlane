import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
	Copy,
	History,
	KeyRound,
	MoreHorizontal,
	Pencil,
	Plus,
	RefreshCw,
	RotateCcw,
	Route as RouteIcon,
	SearchX,
	SlidersHorizontal,
	Trash2,
	Users,
	X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { RelayEntryDrawer } from "@/components/gateway/relay-entry-drawer";
import { ShareEditorDrawer } from "@/components/gateway/share-editor-drawer";
import {
	IconButton,
	Page,
	PageHeader,
	Panel,
	SearchInput,
	StatusBadge,
} from "@/components/layout-primitives";
import {
	Alert,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import { Drawer } from "@/components/motion/drawer";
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
import { Card } from "@/components/ui/card";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import type { gateway, subscription } from "@/lib/client.gen";
import { usePageCommands } from "@/lib/shortcuts";
import { toast } from "@/lib/toast";
import { scheduleUndoableAction } from "@/lib/undo";
import { cn } from "@/lib/utils";
import {
	queryKeys,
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

type ShareFilter = "all" | "enabled" | "unassigned" | "disabled";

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
	const qc = useQueryClient();
	const [tab, setTab] = useState<"users" | "relays">("users");
	const [origin, setOrigin] = useState("");
	const [shareSearch, setShareSearch] = useState("");
	const [shareFilter, setShareFilter] = useState<ShareFilter>("all");
	const [relayDrawerOpen, setRelayDrawerOpen] = useState(false);
	const [editingRelay, setEditingRelay] =
		useState<gateway.RelayEntryItem | null>(null);

	const [shareDrawerOpen, setShareDrawerOpen] = useState(false);
	const [editingShare, setEditingShare] =
		useState<gateway.UserShareItem | null>(null);
	const [logsShare, setLogsShare] = useState<gateway.UserShareItem | null>(
		null,
	);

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

	const filteredShares = useMemo(() => {
		const q = shareSearch.trim().toLowerCase();
		return shares.filter((s) => {
			if (shareFilter === "enabled" && !s.enabled) return false;
			if (shareFilter === "disabled" && s.enabled) return false;
			if (shareFilter === "unassigned" && !summarizeAssignment(s).unassigned)
				return false;
			if (!q) return true;
			const assignment = summarizeAssignment(s).text;
			return (
				s.name.toLowerCase().includes(q) ||
				(s.remark ?? "").toLowerCase().includes(q) ||
				assignment.toLowerCase().includes(q)
			);
		});
	}, [shares, shareSearch, shareFilter]);

	const unassignedCount = useMemo(
		() => shares.filter((s) => summarizeAssignment(s).unassigned).length,
		[shares],
	);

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

	// Undo-first guard for token rotation: 5.5s window to cancel before old URLs invalidate
	const handleRotateToken = (share: gateway.UserShareItem) => {
		scheduleUndoableAction({
			title: `即将重置「${share.name}」的订阅令牌`,
			description: "5 秒后生效，旧订阅链接将立即失效 · 可点击撤销取消",
			undoLabel: "取消重置",
			undoneTitle: "已取消重置订阅令牌",
			errorTitle: "重置令牌失败",
			durationMs: 5500,
			onOptimistic: () => {},
			onUndo: () => {},
			onCommit: () => rotateTokenMut.mutateAsync(share.id),
			onCommitted: () =>
				toast.success(`已重置「${share.name}」的订阅令牌，旧链接已失效`),
		});
	};

	// Undo-first optimistic deletion for user share
	const handleDeleteShare = (target: gateway.UserShareItem) => {
		const prev = qc.getQueryData<gateway.UserSharesResponse>(
			queryKeys.gatewayShares(),
		);
		scheduleUndoableAction({
			title: `已移除用户「${target.name}」`,
			description: "仅从 NodePlane 移除，不影响 Celerity 原账号 · 5 秒内可撤销",
			undoneTitle: `已恢复用户「${target.name}」`,
			errorTitle: "删除用户失败，已恢复",
			durationMs: 5500,
			onOptimistic: () => {
				if (prev) {
					qc.setQueryData<gateway.UserSharesResponse>(
						queryKeys.gatewayShares(),
						{
							...prev,
							shares: prev.shares.filter((s) => s.id !== target.id),
						},
					);
				}
			},
			onUndo: () => {
				if (prev) qc.setQueryData(queryKeys.gatewayShares(), prev);
			},
			onCommit: () => deleteShareMut.mutateAsync(target.id),
		});
	};

	// Undo-first optimistic deletion for relay entry
	const handleDeleteRelay = (target: gateway.RelayEntryItem) => {
		const prev = qc.getQueryData<gateway.RelayEntriesResponse>(
			queryKeys.gatewayRelayEntries(),
		);
		scheduleUndoableAction({
			title: `已删除中转入口「${target.name}」`,
			description: "5 秒内可点击撤销恢复该入口",
			undoneTitle: `已恢复中转入口「${target.name}」`,
			errorTitle: "删除入口失败，已恢复",
			durationMs: 5500,
			onOptimistic: () => {
				if (prev) {
					qc.setQueryData<gateway.RelayEntriesResponse>(
						queryKeys.gatewayRelayEntries(),
						{
							...prev,
							entries: prev.entries.filter((e) => e.id !== target.id),
						},
					);
				}
			},
			onUndo: () => {
				if (prev) qc.setQueryData(queryKeys.gatewayRelayEntries(), prev);
			},
			onCommit: () => deleteRelayMut.mutateAsync(target.id),
		});
	};

	usePageCommands(
		"shares",
		useMemo(() => {
			const cmds = [
				{
					id: "shares:new-user",
					label: "新建用户与节点分配",
					description: "创建独立用户订阅并分配海外节点",
					keywords: ["create", "user", "share", "新建"],
					icon: <Plus className="size-4" />,
					run: () => {
						setEditingShare(null);
						setShareDrawerOpen(true);
					},
				},
				{
					id: "shares:new-relay",
					label: "新增中转入口",
					keywords: ["relay", "中转", "入口"],
					icon: <RouteIcon className="size-4" />,
					run: () => {
						setTab("relays");
						setEditingRelay(null);
						setRelayDrawerOpen(true);
					},
				},
			];
			if (celerityConfigured) {
				cmds.unshift({
					id: "shares:sync-celerity",
					label: "从 Celerity 同步用户与入口",
					description: "拉取 oversea.rhzy.ai/panel 现有用户",
					keywords: ["celerity", "sync", "同步"],
					icon: <RefreshCw className="size-4" />,
					run: handleSyncCelerity,
				});
			}
			return cmds;
		}, [celerityConfigured]),
	);

	const shareColumns: TableColumn<gateway.UserShareItem>[] = [
		{
			key: "name",
			header: "用户",
			width: "190px",
			cell: (s) => (
				<div className="min-w-0 leading-tight">
					<div
						className="truncate font-medium text-foreground text-sm"
						title={s.name}
					>
						{s.name}
					</div>
					<div
						className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground"
						title={s.bound_proxy_account || "未绑定账号"}
					>
						{s.bound_proxy_account || "—"}
					</div>
				</div>
			),
		},
		{
			key: "status",
			header: "状态",
			width: "96px",
			cell: (s) => {
				const expired =
					Boolean(s.expires_at) &&
					new Date(s.expires_at).getTime() < Date.now();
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
			width: "230px",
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
							{s.route_lan_via_relay && <Badge tone="neutral">公司内网</Badge>}
						</div>
					</div>
				);
			},
		},
		{
			key: "link",
			header: "订阅链接",
			cell: (s) => {
				const url = resolveShareURL(s);
				return (
					<div className="min-w-0 space-y-1">
						<div className="flex min-w-0 items-center gap-1.5">
							<span
								className="min-w-0 flex-1 truncate font-mono text-muted-foreground text-xs"
								title={url}
							>
								{url}
							</span>
							<IconButton
								label={`复制 ${s.name} 订阅链接`}
								icon={<Copy className="size-3.5" />}
								className="shrink-0"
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
								onClick={() => handleDeleteShare(s)}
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

	const hasShareFilters = Boolean(shareSearch.trim() || shareFilter !== "all");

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
								<RefreshCw className="mr-1.5 size-3.5" />从 Celerity 同步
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
					{!celerityConfigured && !sharesQuery.isLoading && (
						<Alert variant="info">
							<AlertIcon>
								<Users className="size-4" />
							</AlertIcon>
							<AlertContent>
								<AlertTitle>未检测到 Celerity 同步配置</AlertTitle>
								<AlertDescription>
									配置环境变量 `CELERITY_API_URL` 与 `CELERITY_API_KEY`
									后，可一键同步 `oversea.rhzy.ai/panel`
									现有用户并沿用原订阅链接。
								</AlertDescription>
							</AlertContent>
						</Alert>
					)}

					<Panel
						title="用户列表"
						description="Clash / Mihomo 与 Shadowrocket 客户端会自动识别各自适配格式；用户原 oversea 订阅链接无需修改。"
					>
						{sharesQuery.isLoading ? (
							<div className="space-y-2">
								<Skeleton className="h-10 w-64 rounded-xl" />
								<Skeleton className="h-56 w-full rounded-xl" />
							</div>
						) : sharesQuery.isError ? (
							<RequestError
								compact
								title="无法加载用户列表"
								onRetry={() => void sharesQuery.refetch()}
								retrying={sharesQuery.isFetching}
							/>
						) : shares.length === 0 ? (
							<EmptyState
								icon={<Users className="size-6" />}
								title="暂无用户记录"
								description="同步现有 Celerity 用户，或手动新建用户并按需勾选下发的海外节点。"
								action={
									<div className="flex flex-wrap items-center justify-center gap-2">
										{celerityConfigured && (
											<Button
												variant="outline"
												size="sm"
												loading={syncCelerityMut.isPending}
												onClick={handleSyncCelerity}
											>
												<RefreshCw className="size-3.5" />从 Celerity 同步
											</Button>
										)}
										<Button
											size="sm"
											onClick={() => {
												setEditingShare(null);
												setShareDrawerOpen(true);
											}}
										>
											<Plus className="size-3.5" />
											新建用户
										</Button>
									</div>
								}
							/>
						) : (
							<div className="space-y-3">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex flex-wrap items-center gap-2">
										<SearchInput
											label="搜索用户"
											value={shareSearch}
											onChange={(v) => setShareSearch(v)}
											onClear={() => setShareSearch("")}
											placeholder="搜索用户名、备注或已分配节点…"
											className="w-60"
										/>
										<div className="flex flex-wrap items-center gap-1">
											{(
												[
													{ id: "all", label: `全部 (${shares.length})` },
													{ id: "enabled", label: "启用中" },
													{
														id: "unassigned",
														label: `待分配 (${unassignedCount})`,
													},
													{ id: "disabled", label: "已停用" },
												] as const
											).map((f) => (
												<button
													key={f.id}
													type="button"
													aria-pressed={shareFilter === f.id}
													onClick={() => setShareFilter(f.id)}
													className={cn(
														"rounded-lg border px-2.5 py-1 font-medium text-xs transition-colors",
														shareFilter === f.id
															? "border-primary/40 bg-primary/10 text-primary"
															: "border-border text-muted-foreground hover:bg-muted",
													)}
												>
													{f.label}
												</button>
											))}
										</div>
									</div>
									<span className="text-muted-foreground text-xs tabular-nums">
										显示 {filteredShares.length} / {shares.length}
									</span>
								</div>

								{filteredShares.length === 0 ? (
									<EmptyState
										icon={SearchX}
										title="没有匹配的用户"
										description="尝试更换关键词或重置上方状态筛选。"
										action={
											hasShareFilters ? (
												<Button
													size="sm"
													variant="outline"
													onClick={() => {
														setShareSearch("");
														setShareFilter("all");
													}}
												>
													<RotateCcw className="size-3.5" />
													重置筛选
												</Button>
											) : undefined
										}
									/>
								) : (
									<Table
										columns={shareColumns}
										data={filteredShares}
										getRowId={(row) => row.id}
										height={520}
										rowHeight={68}
									/>
								)}
							</div>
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
							<div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
								{[0, 1, 2].map((k) => (
									<Skeleton key={k} className="h-28 w-full rounded-xl" />
								))}
							</div>
						) : relaysQuery.isError ? (
							<RequestError
								compact
								title="无法加载中转入口"
								onRetry={() => void relaysQuery.refetch()}
								retrying={relaysQuery.isFetching}
							/>
						) : relays.length === 0 ? (
							<EmptyState
								icon={<RouteIcon className="size-6" />}
								title="暂无中转入口"
								description="可从 Celerity 自动导入入口，或手动添加自定义中转节点。"
								action={
									<div className="flex flex-wrap items-center justify-center gap-2">
										{celerityConfigured && (
											<Button
												variant="outline"
												size="sm"
												loading={syncCelerityMut.isPending}
												onClick={handleSyncCelerity}
											>
												<RefreshCw className="size-3.5" />从 Celerity 同步
											</Button>
										)}
										<Button
											size="sm"
											onClick={() => {
												setEditingRelay(null);
												setRelayDrawerOpen(true);
											}}
										>
											<Plus className="size-3.5" />
											新增入口
										</Button>
									</div>
								}
							/>
						) : (
							<div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
								{relays.map((r) => (
									<Card
										key={r.id}
										size="compact"
										className="flex flex-col justify-between gap-2.5 p-3.5"
									>
										<div className="flex items-start justify-between gap-2">
											<div className="min-w-0">
												<div className="flex items-center gap-1.5">
													<span className="truncate font-medium">{r.name}</span>
													<Badge tone="neutral">{r.protocol}</Badge>
												</div>
												<p className="mt-1 truncate font-mono text-muted-foreground text-xs">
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
										<div className="flex items-center justify-end gap-1 border-border/60 border-t pt-2">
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
												onClick={() => handleDeleteRelay(r)}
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
				<div className="flex items-center justify-between border-border border-b px-5 py-4">
					<div>
						<h2 className="font-semibold text-base">
							拉取记录 · {logsShare?.name}
						</h2>
						<p className="mt-0.5 text-muted-foreground text-xs">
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
						<div className="space-y-2">
							<Skeleton className="h-16 w-full rounded-lg" />
							<Skeleton className="h-16 w-full rounded-lg" />
						</div>
					) : logsQuery.isError ? (
						<RequestError
							compact
							title="拉取记录加载失败"
							onRetry={() => void logsQuery.refetch()}
							retrying={logsQuery.isFetching}
						/>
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
										<span className="font-medium font-mono">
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
		</Page>
	);
}
