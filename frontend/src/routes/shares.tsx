import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
	Copy,
	FileCode2,
	History,
	KeyRound,
	MoreHorizontal,
	Pencil,
	Plus,
	RotateCcw,
	Route as RouteIcon,
	SearchX,
	SlidersHorizontal,
	Trash2,
	Users,
	X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ClashTemplateDrawer } from "@/components/gateway/clash-template-drawer";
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
	useDeleteClashTemplate,
	useDeleteRelayEntry,
	useDeleteUserShare,
	useGatewayClashTemplates,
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
const EMPTY_TEMPLATES: gateway.ClashTemplateItem[] = [];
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
	const [tab, setTab] = useState<"users" | "relays" | "templates">("users");
	const [origin, setOrigin] = useState("");
	const [shareSearch, setShareSearch] = useState("");
	const [shareFilter, setShareFilter] = useState<ShareFilter>("all");
	const [relayDrawerOpen, setRelayDrawerOpen] = useState(false);
	const [editingRelay, setEditingRelay] =
		useState<gateway.RelayEntryItem | null>(null);

	const [templateDrawerOpen, setTemplateDrawerOpen] = useState(false);
	const [editingTemplate, setEditingTemplate] =
		useState<gateway.ClashTemplateItem | null>(null);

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
	const templatesQuery = useGatewayClashTemplates();
	const subsQuery = useSubscriptions();
	const logsQuery = useUserShareLogs(logsShare?.id ?? null);

	const deleteRelayMut = useDeleteRelayEntry();
	const deleteTemplateMut = useDeleteClashTemplate();
	const deleteShareMut = useDeleteUserShare();
	const rotateTokenMut = useRotateUserShareToken();

	const relays = relaysQuery.data?.entries ?? EMPTY_RELAYS;
	const shares = sharesQuery.data?.shares ?? EMPTY_SHARES;
	const templates = templatesQuery.data?.templates ?? EMPTY_TEMPLATES;
	const celeritySubBase = sharesQuery.data?.celerity_sub_base_url ?? "";
	const subscriptions = subsQuery.data?.subscriptions ?? EMPTY_SUBS;
	const shareLogs = logsQuery.data?.logs ?? EMPTY_LOGS;

	const templateNameByID = useMemo(() => {
		const map = new Map<string, string>();
		for (const t of templates) {
			map.set(t.id, t.name);
		}
		return map;
	}, [templates]);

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

	const copyTemplateYAML = async (tpl: gateway.ClashTemplateItem) => {
		try {
			await navigator.clipboard.writeText(tpl.yaml_content);
			toast.success(`已复制模板「${tpl.name}」的 YAML`);
		} catch {
			toast.error("剪贴板写入失败，请检查浏览器权限");
		}
	};

	// Undo-first optimistic deletion for Clash template
	const handleDeleteTemplate = (target: gateway.ClashTemplateItem) => {
		if (target.share_count > 0) {
			toast.error(
				`仍有 ${target.share_count} 个用户正在使用此模板，请先切换他们的模板`,
			);
			return;
		}
		const prev = qc.getQueryData<gateway.ClashTemplatesResponse>(
			queryKeys.gatewayClashTemplates(),
		);
		scheduleUndoableAction({
			title: `已删除 Clash 模板「${target.name}」`,
			description: "5 秒内可点击撤销恢复该模板",
			undoneTitle: `已恢复 Clash 模板「${target.name}」`,
			errorTitle: "删除模板失败，已恢复",
			durationMs: 5500,
			onOptimistic: () => {
				if (prev) {
					qc.setQueryData<gateway.ClashTemplatesResponse>(
						queryKeys.gatewayClashTemplates(),
						{
							...prev,
							templates: prev.templates.filter((t) => t.id !== target.id),
						},
					);
				}
			},
			onUndo: () => {
				if (prev) qc.setQueryData(queryKeys.gatewayClashTemplates(), prev);
			},
			onCommit: () => deleteTemplateMut.mutateAsync(target.id),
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
			description: "删除后该订阅链接与 Hysteria2 凭据将立即失效 · 5 秒内可撤销",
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
		useMemo(
			() => [
				{
					id: "shares:new-user",
					label: "新建用户与节点分配",
					description: "创建独立用户订阅并分配中转或海外节点",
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
				{
					id: "shares:new-template",
					label: "新建 Clash 模板",
					keywords: ["clash", "template", "yaml", "模板"],
					icon: <FileCode2 className="size-4" />,
					run: () => {
						setTab("templates");
						setEditingTemplate(null);
						setTemplateDrawerOpen(true);
					},
				},
			],
			[],
		),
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
				if (!s.enabled) return <StatusBadge tone="neutral" label="已停用" />;
				if (expired) return <StatusBadge tone="warning" label="已过期" />;
				return <StatusBadge tone="success" label="启用中" />;
			},
		},
		{
			key: "assignment",
			header: "节点与模板",
			width: "260px",
			cell: (s) => {
				const summary = summarizeAssignment(s);
				const tplName = s.clash_template_id
					? (templateNameByID.get(s.clash_template_id) ?? "自定义模板")
					: "内置智能模板";
				return (
					<div className="min-w-0 leading-tight">
						<p
							className={cn(
								"truncate text-sm",
								summary.unassigned
									? "text-muted-foreground"
									: "font-medium text-foreground",
							)}
							title={summary.text}
						>
							{summary.text}
						</p>
						<div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
							<span
								className={cn(
									"shrink-0 rounded px-1.5 py-0.5 font-medium text-[10px]",
									s.relay_mode === "relay"
										? "bg-primary/10 text-primary"
										: "bg-muted text-muted-foreground",
								)}
							>
								{s.relay_mode === "relay" ? "遵义中转" : "直连出海"}
							</span>
							<span className="truncate" title={tplName}>
								{tplName}
								{!s.clash_template_id && s.route_lan_via_relay ? " · 内网" : ""}
							</span>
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
					<div className="min-w-0 leading-tight">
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
						<p className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">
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
			width: "148px",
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
				description="统一管理用户订阅、遵义中转入口、Hysteria2 认证凭据与 Clash YAML 规则模板。"
				actions={
					<div className="flex items-center gap-2">
						<Button
							variant="outline"
							onClick={() => {
								setEditingTemplate(null);
								setTemplateDrawerOpen(true);
							}}
						>
							<FileCode2 className="mr-1.5 size-3.5" />
							新建 Clash 模板
						</Button>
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

			<Tabs
				value={tab}
				onValueChange={(v) => setTab(v as "users" | "relays" | "templates")}
			>
				<TabsList className="mb-4">
					<TabsTrigger value="users">
						<Users className="mr-1.5 size-3.5" />
						用户分配 ({shares.length})
					</TabsTrigger>
					<TabsTrigger value="relays">
						<RouteIcon className="mr-1.5 size-3.5" />
						中转入口 ({relays.length})
					</TabsTrigger>
					<TabsTrigger value="templates">
						<FileCode2 className="mr-1.5 size-3.5" />
						Clash 模板 ({templates.length})
					</TabsTrigger>
				</TabsList>

				<TabsContent value="users" className="space-y-4">
					<Panel
						title="用户列表"
						description="Clash / Mihomo 与 Shadowrocket 客户端会自动识别各自适配格式；既有订阅链接与 Hysteria2 凭据完全保留。"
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
								description="新建用户后系统将自动签发 Hysteria2 凭据与独立订阅链接。"
								action={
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
										height={560}
										rowHeight={60}
										className="rounded-xl"
									/>
								)}
							</div>
						)}
					</Panel>
				</TabsContent>

				<TabsContent value="relays">
					<Panel
						title="遵义中转入口池"
						description="管理 Hysteria2 / VLESS 等遵义前置中转入口；用户连接这些端口时将由 NodePlane 直接鉴权。"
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
								description="点击新增入口来添加遵义 Hysteria2 或其他前置中转节点。"
								action={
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

				<TabsContent value="templates">
					<Panel
						title="Clash 配置模板库"
						description="编辑可复用的 Clash / Mihomo YAML 规则模板；模板修改后会立即作用于绑定用户的订阅拉取。"
						actions={
							<Button
								size="sm"
								variant="outline"
								onClick={() => {
									setEditingTemplate(null);
									setTemplateDrawerOpen(true);
								}}
							>
								<Plus className="mr-1 size-3.5" />
								新建模板
							</Button>
						}
					>
						{templatesQuery.isLoading ? (
							<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
								{[0, 1].map((k) => (
									<Skeleton key={k} className="h-36 w-full rounded-xl" />
								))}
							</div>
						) : templatesQuery.isError ? (
							<RequestError
								compact
								title="无法加载 Clash 模板"
								onRetry={() => void templatesQuery.refetch()}
								retrying={templatesQuery.isFetching}
							/>
						) : templates.length === 0 ? (
							<EmptyState
								icon={<FileCode2 className="size-6" />}
								title="暂无自定义 Clash 模板"
								description="创建 Clash YAML 模板以统一管理策略组与分流规则（占位符 __PROXIES__ 会自动替换为可用节点）。"
								action={
									<Button
										size="sm"
										onClick={() => {
											setEditingTemplate(null);
											setTemplateDrawerOpen(true);
										}}
									>
										<Plus className="size-3.5" />
										新建模板
									</Button>
								}
							/>
						) : (
							<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
								{templates.map((tpl) => {
									const ruleLines = tpl.yaml_content
										.split("\n")
										.filter((l) => l.trim().startsWith("- ")).length;
									return (
										<Card
											key={tpl.id}
											size="compact"
											className="flex flex-col justify-between gap-3 p-4"
										>
											<div className="space-y-1.5">
												<div className="flex items-start justify-between gap-2">
													<div className="flex min-w-0 flex-wrap items-center gap-1.5">
														<span className="truncate font-semibold text-sm">
															{tpl.name}
														</span>
														{tpl.is_default && <Badge tone="info">默认</Badge>}
													</div>
													<Badge tone="neutral" className="shrink-0">
														{tpl.share_count} 人使用
													</Badge>
												</div>
												{tpl.description && (
													<p className="text-muted-foreground text-xs">
														{tpl.description}
													</p>
												)}
												<pre className="max-h-24 overflow-hidden rounded-lg border border-border/60 bg-muted/25 p-2 font-mono text-[11px] text-muted-foreground">
													{tpl.yaml_content.trim()}
												</pre>
											</div>
											<div className="flex items-center justify-between border-border/60 border-t pt-2.5 text-[11px] text-muted-foreground">
												<span>
													约 {ruleLines} 条条目 · 更新于{" "}
													{formatTime(tpl.updated_at)}
												</span>
												<div className="flex items-center gap-1">
													<IconButton
														label={`复制 ${tpl.name} YAML`}
														icon={<Copy className="size-3.5" />}
														onClick={() => void copyTemplateYAML(tpl)}
													/>
													<IconButton
														label={`编辑 ${tpl.name}`}
														icon={<Pencil className="size-3.5" />}
														onClick={() => {
															setEditingTemplate(tpl);
															setTemplateDrawerOpen(true);
														}}
													/>
													<IconButton
														label={`删除 ${tpl.name}`}
														icon={
															<Trash2 className="size-3.5 text-destructive" />
														}
														onClick={() => handleDeleteTemplate(tpl)}
													/>
												</div>
											</div>
										</Card>
									);
								})}
							</div>
						)}
					</Panel>
				</TabsContent>
			</Tabs>

			<ClashTemplateDrawer
				open={templateDrawerOpen}
				onOpenChange={setTemplateDrawerOpen}
				template={editingTemplate}
				shares={shares}
			/>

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
				templates={templates}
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
