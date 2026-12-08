import { createFileRoute } from "@tanstack/react-router";
import {
	Copy,
	History,
	KeyRound,
	Pencil,
	Plus,
	RefreshCw,
	Route as RouteIcon,
	ShieldCheck,
	Trash2,
	Users,
	X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
import { formatBytes } from "@/lib/format";
import {
	useDeleteRelayEntry,
	useDeleteUserShare,
	useGatewayProxyAccounts,
	useGatewayRelayEntries,
	useGatewayShares,
	useRotateUserShareToken,
	useSubscriptions,
	useUserShareLogs,
} from "@/queries";

export const Route = createFileRoute("/shares")({
	component: SharesPage,
});

const EMPTY_RELAYS: gateway.RelayEntryItem[] = [];
const EMPTY_SHARES: gateway.UserShareItem[] = [];
const EMPTY_SUBS: subscription.Subscription[] = [];
const EMPTY_ACCOUNTS: gateway.ProxyAccountItem[] = [];
const EMPTY_LOGS: gateway.SharePullLogItem[] = [];

function formatTime(iso: string) {
	if (!iso) return "从未拉取";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "—";
	return d.toLocaleString("zh-CN", {
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	});
}

function SharesPage() {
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
	const accountsQuery = useGatewayProxyAccounts({
		Range: "24h",
		Source: "all",
	});
	const logsQuery = useUserShareLogs(logsShare?.id ?? null);

	const deleteRelayMut = useDeleteRelayEntry();
	const deleteShareMut = useDeleteUserShare();
	const rotateTokenMut = useRotateUserShareToken();

	const relays = relaysQuery.data?.entries ?? EMPTY_RELAYS;
	const shares = sharesQuery.data?.shares ?? EMPTY_SHARES;
	const subscriptions = subsQuery.data?.subscriptions ?? EMPTY_SUBS;
	const proxyAccounts = accountsQuery.data?.accounts ?? EMPTY_ACCOUNTS;
	const shareLogs = logsQuery.data?.logs ?? EMPTY_LOGS;

	const enabledRelaysCount = useMemo(
		() => relays.filter((r) => r.enabled).length,
		[relays],
	);

	const copyShareURL = async (
		share: gateway.UserShareItem,
		target: "mihomo" | "clash-raw" | "base64",
	) => {
		const base = origin || "";
		const suffix = target === "mihomo" ? "" : `?target=${target}`;
		const url = `${base}/api/gateway/sub/${share.token}${suffix}`;
		try {
			await navigator.clipboard.writeText(url);
			toast.success(
				`已复制「${share.name}」的 ${target === "mihomo" ? "Mihomo 完整配置" : target === "clash-raw" ? "Clash 节点池" : "Base64"} 订阅链接`,
			);
		} catch {
			toast.error("剪贴板写入失败，请检查浏览器权限");
		}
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
			header: "用户与模式",
			width: "240px",
			cell: (s) => {
				const expired =
					Boolean(s.expires_at) && new Date(s.expires_at).getTime() < Date.now();
				return (
					<div className="min-w-0 space-y-1">
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="truncate font-medium">{s.name}</span>
							<Badge tone={s.relay_mode === "relay" ? "info" : "neutral"}>
								{s.relay_mode === "relay" ? "遵义中转" : "直连出海"}
							</Badge>
							{!s.enabled ? (
								<StatusBadge tone="neutral" label="已停用" />
							) : expired ? (
								<StatusBadge tone="warning" label="已过期" />
							) : (
								<StatusBadge tone="success" label="启用中" />
							)}
						</div>
						<p className="truncate text-xs text-muted-foreground">
							{s.remark ||
								(s.countries.length > 0
									? `地区: ${s.countries.join(",")}`
									: "全地区优选节点")}
							{s.expires_at ? ` · 到期 ${s.expires_at.slice(0, 10)}` : ""}
						</p>
					</div>
				);
			},
		},
		{
			key: "bound",
			header: "绑定账号用量",
			width: "210px",
			cell: (s) => {
				if (!s.bound_proxy_account) {
					return (
						<span className="text-xs text-muted-foreground">未绑定远程账号</span>
					);
				}
				const total = s.bound_upload_bytes + s.bound_download_bytes;
				return (
					<div className="space-y-0.5 text-xs">
						<div className="flex items-center gap-1.5">
							<span className="font-mono font-medium">
								{s.bound_proxy_account}
							</span>
							{s.bound_proxy_source && (
								<Badge tone="neutral" className="text-[10px]">
									{s.bound_proxy_source}
								</Badge>
							)}
							{s.bound_online && (
								<span className="size-2 rounded-full bg-emerald-500" title="在线" />
							)}
						</div>
						<p className="font-mono text-[11px] text-muted-foreground">
							↑ {formatBytes(s.bound_upload_bytes)} · ↓{" "}
							{formatBytes(s.bound_download_bytes)} ({formatBytes(total)})
						</p>
					</div>
				);
			},
		},
		{
			key: "audit",
			header: "拉取审计",
			width: "210px",
			cell: (s) => (
				<div className="space-y-0.5 text-xs">
					<div className="flex items-center gap-1.5">
						<span className="font-mono font-medium">{s.pull_count} 次</span>
						<span className="text-muted-foreground">
							· {formatTime(s.last_pulled_at)}
						</span>
					</div>
					<p
						className="truncate font-mono text-[11px] text-muted-foreground"
						title={s.last_user_agent || ""}
					>
						{s.last_client_ip || "—"}
						{s.last_user_agent ? ` · ${s.last_user_agent}` : ""}
					</p>
				</div>
			),
		},
		{
			key: "actions",
			header: "操作",
			align: "right",
			width: "230px",
			cell: (s) => (
				<div className="flex items-center justify-end gap-1">
					<DropdownMenu>
						<DropdownMenuTrigger className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs font-medium hover:bg-muted">
							<Copy className="size-3" />
							复制链接
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuItem onClick={() => void copyShareURL(s, "mihomo")}>
								Mihomo 完整配置（推荐）
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={() => void copyShareURL(s, "clash-raw")}
							>
								仅 Clash 节点池 (proxies)
							</DropdownMenuItem>
							<DropdownMenuItem onClick={() => void copyShareURL(s, "base64")}>
								Base64 通用节点链接
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>

					<IconButton
						label="查看拉取记录"
						icon={<History className="size-3.5" />}
						onClick={() => setLogsShare(s)}
					/>
					<IconButton
						label="重置令牌"
						icon={<KeyRound className="size-3.5" />}
						onClick={() => handleRotateToken(s)}
					/>
					<IconButton
						label="编辑分享"
						icon={<Pencil className="size-3.5" />}
						onClick={() => {
							setEditingShare(s);
							setShareDrawerOpen(true);
						}}
					/>
					<IconButton
						label="删除分享"
						icon={<Trash2 className="size-3.5 text-destructive" />}
						onClick={() => setDeletingShare(s)}
					/>
				</div>
			),
		},
	];

	return (
		<Page>
			<PageHeader
				title="托管中转订阅分发"
				description="为用户下发带遵义前置中转链与完整分流规则的 Mihomo 订阅：用户可在客户端自由选节点，海外流量回遵义统计，网关自动防三跳回环。"
				actions={
					<div className="flex items-center gap-2">
						<Button
							variant="outline"
							onClick={() => {
								void relaysQuery.refetch();
								void sharesQuery.refetch();
							}}
						>
							<RefreshCw className="mr-1.5 size-3.5" />
							刷新
						</Button>
						<Button
							variant="outline"
							onClick={() => {
								setEditingRelay(null);
								setRelayDrawerOpen(true);
							}}
						>
							<RouteIcon className="mr-1.5 size-3.5" />
							新增中转入口
						</Button>
						<Button
							onClick={() => {
								setEditingShare(null);
								setShareDrawerOpen(true);
							}}
						>
							<Plus className="mr-1.5 size-3.5" />
							新建用户订阅
						</Button>
					</div>
				}
			/>

			<div className="space-y-5">
				<Alert variant="info">
					<AlertIcon>
						<ShieldCheck className="size-4" />
					</AlertIcon>
					<AlertContent>
						<AlertTitle>中转架构说明</AlertTitle>
						<AlertDescription>
							默认为「遵义中转」模式：客户端通过 `dialer-proxy` 先连遵义入口，再出对应海外节点；网关侧 Mihomo 已配置 `NodePlane-Direct-Nodes` 直连规则，确保节点链路不发生三跳套娃。若当前未启用任何中转入口，中转订阅会拒绝下发而不会静默降级为直连。
						</AlertDescription>
					</AlertContent>
				</Alert>

				<div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
					<Card className="p-4">
						<p className="text-xs text-muted-foreground">已启用中转入口</p>
						<p className="mt-1 font-mono text-2xl font-semibold">
							{enabledRelaysCount}
							<span className="ml-1 text-xs font-normal text-muted-foreground">
								/ {relays.length}
							</span>
						</p>
					</Card>
					<Card className="p-4">
						<p className="text-xs text-muted-foreground">已配置用户订阅</p>
						<p className="mt-1 font-mono text-2xl font-semibold">
							{shares.filter((s) => s.enabled).length}
							<span className="ml-1 text-xs font-normal text-muted-foreground">
								/ {shares.length}
							</span>
						</p>
					</Card>
					<Card className="p-4">
						<p className="text-xs text-muted-foreground">累计订阅拉取次数</p>
						<p className="mt-1 font-mono text-2xl font-semibold">
							{shares.reduce((acc, s) => acc + (s.pull_count || 0), 0)}
						</p>
					</Card>
				</div>

				<Panel
					title="遵义中转入口池"
					description="可配置移动/电信双线入口（如 Hysteria2 / VLESS / AnyTLS）；多入口会自动在客户端生成故障切换与手动选择组。"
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
							添加入口
						</Button>
					}
				>
					{relaysQuery.isLoading ? (
						<Skeleton className="h-24 w-full" />
					) : relays.length === 0 ? (
						<EmptyState
							icon={<RouteIcon className="size-6" />}
							title="暂无中转入口"
							description="添加遵义公网 Hysteria2 或 s-ui 入口后，即可在托管订阅中自动注入 dialer-proxy。"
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
									<div className="flex items-center justify-between border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
										<span>
											{r.has_default_auth ? "已配默认凭据" : "无默认凭据"}
										</span>
										<div className="flex items-center gap-1">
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
									</div>
								</Card>
							))}
						</div>
					)}
				</Panel>

				<Panel
					title="用户订阅与链接分发"
					description="每个用户拥有独立 Token、可选过滤条件及拉取审计；绑定远程账号后还会同步返回剩余用量 header。"
					actions={
						<Button
							size="sm"
							onClick={() => {
								setEditingShare(null);
								setShareDrawerOpen(true);
							}}
						>
							<Plus className="mr-1 size-3.5" />
							新建用户订阅
						</Button>
					}
				>
					{sharesQuery.isLoading ? (
						<Skeleton className="h-44 w-full" />
					) : shares.length === 0 ? (
						<EmptyState
							icon={<Users className="size-6" />}
							title="暂无托管订阅"
							description="点击「新建用户订阅」即可生成带独立令牌的 Mihomo 托管订阅地址。"
						/>
					) : (
						<Table
							columns={shareColumns}
							data={shares}
							getRowId={(row) => row.id}
							height={460}
							rowHeight={60}
						/>
					)}
				</Panel>
			</div>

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
				proxyAccounts={proxyAccounts}
			/>

			<Drawer
				open={Boolean(logsShare)}
				onOpenChange={(v) => {
					if (!v) setLogsShare(null);
				}}
				ariaLabel="订阅拉取审计日志"
				className="w-[480px] max-w-[94vw]"
			>
				<div className="flex items-center justify-between border-b border-border px-5 py-4">
					<div>
						<h2 className="text-base font-semibold">
							拉取审计日志 · {logsShare?.name}
						</h2>
						<p className="mt-0.5 text-xs text-muted-foreground">
							最近 50 次客户端拉取记录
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
							description="当用户在客户端导入或刷新订阅链接后，这里会记录 IP、客户端 UA 与下发节点数。"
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
				description={`确定要删除中转入口「${deletingRelay?.name ?? ""}」吗？依赖该入口的中转订阅将不再使用它。`}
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
				title="删除用户订阅"
				description={`确定要删除用户分享「${deletingShare?.name ?? ""}」吗？原订阅链接和历史拉取日志将同步清除。`}
				confirmLabel="删除"
				pending={deleteShareMut.isPending}
				onConfirm={() => {
					if (!deletingShare) return;
					deleteShareMut.mutate(deletingShare.id, {
						onSuccess: () => {
							toast.success(`已删除订阅「${deletingShare.name}」`);
							setDeletingShare(null);
						},
						onError: (err) => {
							toast.error(isApiError(err) ? err.message : "删除订阅失败");
						},
					});
				}}
			/>
		</Page>
	);
}
