import {
	ArrowDown,
	ArrowUp,
	GripVertical,
	Lock,
	Pencil,
	Plus,
	RefreshCw,
	Save,
	ShieldCheck,
	Trash2,
	Undo2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
	Field,
	FieldDescription,
	FieldLabel,
	IconButton,
	Panel,
	SearchInput,
	StatusBadge,
	Textarea,
	Toolbar,
} from "@/components/layout-primitives";
import {
	Alert,
	AlertAction,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	ComboboxTrigger,
} from "@/components/motion/combobox";
import { Drawer } from "@/components/motion/drawer";
import {
	SortableList,
	SortableListGroup,
	SortableListHandle,
	SortableListItem,
	SortableListItemContent,
	SortableListUndo,
} from "@/components/motion/sortable-list";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/tooltip";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { toast } from "@/lib/toast";
import { scheduleUndoableAction } from "@/lib/undo";
import {
	useAddGatewayRule,
	useSaveGatewayRules,
	useToggleGatewayRule,
} from "@/queries";

const RULE_TYPE_OPTIONS = [
	{ value: "DOMAIN-SUFFIX", label: "DOMAIN-SUFFIX（域名后缀）" },
	{ value: "DOMAIN", label: "DOMAIN（完整域名）" },
	{ value: "DOMAIN-KEYWORD", label: "DOMAIN-KEYWORD（域名关键字）" },
	{ value: "DOMAIN-REGEX", label: "DOMAIN-REGEX（域名正则）" },
	{ value: "IP-CIDR", label: "IP-CIDR（目标 IPv4 网段）" },
	{ value: "IP-CIDR6", label: "IP-CIDR6（目标 IPv6 网段）" },
	{ value: "SRC-IP-CIDR", label: "SRC-IP-CIDR（来源设备网段）" },
	{ value: "RULE-SET", label: "RULE-SET（规则集）" },
	{ value: "GEOIP", label: "GEOIP（国家/地区 IP 库）" },
	{ value: "GEOSITE", label: "GEOSITE（站点集合）" },
	{ value: "PROCESS-NAME", label: "PROCESS-NAME（进程名）" },
	{ value: "DST-PORT", label: "DST-PORT（目标端口）" },
	{ value: "MATCH", label: "MATCH（兜底规则）" },
	{ value: "RAW", label: "RAW（原始表达式 / 复合规则）" },
];

const NO_RESOLVE_TYPES = new Set([
	"IP-CIDR",
	"IP-CIDR6",
	"SRC-IP-CIDR",
	"GEOIP",
	"RULE-SET",
]);

function substringComboboxFilter(
	value: string,
	query: string,
	keywords: string[],
) {
	const needle = query.trim().toLowerCase();
	if (!needle) return true;
	const hay = [value, ...keywords].join(" ").toLowerCase();
	return hay.includes(needle);
}

function targetBadgeTone(proxy: string) {
	if (proxy === "Claude") return "success" as const;
	if (proxy === "DIRECT") return "warning" as const;
	if (proxy === "REJECT" || proxy === "Block") return "error" as const;
	return "neutral" as const;
}

function isProtectedClaudeRule(rule: gateway.RuleItem) {
	const low = rule.payload.toLowerCase();
	return (
		rule.proxy === "Claude" &&
		(low.includes("claude") || low.includes("anthropic"))
	);
}

const EMPTY_RULES: gateway.RuleItem[] = [];
const DEFAULT_TARGETS = ["DIRECT", "REJECT", "Claude", "国外", "国内"];
const EMPTY_RULE_SETS: string[] = [];

const EMPTY_EDITABLE_RULE: gateway.EditableRule = {
	raw: "",
	type: "",
	payload: "",
	proxy: "",
	options: "",
};

function toEditableRule(rule: gateway.RuleItem): gateway.EditableRule {
	return {
		raw: rule.raw,
		type: rule.type,
		payload: rule.payload,
		proxy: rule.proxy,
		options: rule.options,
	};
}

function formatRuleSummary(rule: gateway.RuleItem) {
	if (rule.type === "MATCH") return `MATCH,${rule.proxy}`;
	if (rule.type === "RAW") return rule.raw;
	return [rule.type, rule.payload, rule.proxy, rule.options]
		.filter(Boolean)
		.join(",");
}

type SortableRuleItem = gateway.RuleItem & { id: string };

export function RulesWorkbench({
	data,
	loading,
	fetching,
	claudeGuardEnabled,
	onRefresh,
}: {
	data?: gateway.RulesResponse;
	loading: boolean;
	fetching: boolean;
	claudeGuardEnabled: boolean;
	onRefresh: () => void;
}) {
	const [search, setSearch] = useState("");
	const [targetFilter, setTargetFilter] = useState("__all__");
	const [viewMode, setViewMode] = useState<"list" | "reorder">("list");
	const [showAllRows, setShowAllRows] = useState(false);

	// Reorder state
	const [reorderItems, setReorderItems] = useState<SortableRuleItem[]>([]);

	// Drawer state (Add or Edit)
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [editingPos, setEditingPos] = useState<number | null>(null);
	const [formType, setFormType] = useState("DOMAIN-SUFFIX");
	const [formPayload, setFormPayload] = useState("");
	const [formProxy, setFormProxy] = useState("国外");
	const [formRaw, setFormRaw] = useState("");
	const [formNoResolve, setFormNoResolve] = useState(false);
	const [formPosition, setFormPosition] = useState<"top" | "before_match">(
		"top",
	);
	const [closeMatchingOnSave, setCloseMatchingOnSave] = useState(true);

	// Undo-first pending deletions (optimistically hidden during 5.5s undo window)
	const [pendingDeletePositions, setPendingDeletePositions] = useState<
		Set<number>
	>(() => new Set());

	const toggleMut = useToggleGatewayRule();
	const addMut = useAddGatewayRule();
	const saveMut = useSaveGatewayRules();

	const editable = Boolean(data?.editable);
	const rules = data?.rules ?? EMPTY_RULES;
	const targets = data?.targets ?? DEFAULT_TARGETS;
	const ruleSets = data?.rule_sets ?? EMPTY_RULE_SETS;
	const mutating = addMut.isPending || saveMut.isPending;

	const indexedRules = useMemo(
		() => rules.map((r, pos) => ({ ...r, pos })),
		[rules],
	);

	// Sync sortable list items idempotently whenever server rules refresh.
	useEffect(() => {
		const next = rules.map((r, i) => ({
			...r,
			id: `${i}:${r.raw || formatRuleSummary(r)}`,
		}));
		setReorderItems((prev) => {
			if (
				prev.length === next.length &&
				prev.every((item, idx) => item.id === next[idx].id)
			) {
				return prev;
			}
			return next;
		});
	}, [rules]);

	const reorderDirty = useMemo(() => {
		if (reorderItems.length !== rules.length) return false;
		return reorderItems.some((item, i) => {
			const expectedId = `${i}:${rules[i].raw || formatRuleSummary(rules[i])}`;
			return item.id !== expectedId;
		});
	}, [reorderItems, rules]);

	const filteredRules = useMemo(() => {
		const q = search.trim().toLowerCase();
		return indexedRules.filter((r) => {
			if (pendingDeletePositions.has(r.pos)) return false;
			if (targetFilter !== "__all__" && r.proxy !== targetFilter) return false;
			if (!q) return true;
			return (
				r.payload.toLowerCase().includes(q) ||
				r.proxy.toLowerCase().includes(q) ||
				r.type.toLowerCase().includes(q) ||
				r.raw.toLowerCase().includes(q)
			);
		});
	}, [indexedRules, pendingDeletePositions, search, targetFilter]);

	const visibleRules = showAllRows
		? filteredRules
		: filteredRules.slice(0, 120);

	const openAddDrawer = () => {
		setEditingPos(null);
		setFormType("DOMAIN-SUFFIX");
		setFormPayload("");
		setFormProxy(targets.includes("国外") ? "国外" : (targets[0] ?? "DIRECT"));
		setFormRaw("");
		setFormNoResolve(false);
		setFormPosition("top");
		setCloseMatchingOnSave(true);
		setDrawerOpen(true);
	};

	const openEditDrawer = (pos: number) => {
		const target = rules[pos];
		if (!target) return;
		setEditingPos(pos);
		const rt = target.type || "DOMAIN-SUFFIX";
		setFormType(rt);
		setFormPayload(target.payload || "");
		setFormProxy(target.proxy || "DIRECT");
		setFormRaw(target.raw || "");
		setFormNoResolve(
			(target.options || "").toLowerCase().includes("no-resolve"),
		);
		setCloseMatchingOnSave(true);
		setDrawerOpen(true);
	};

	const buildDraftEditableRule = (): gateway.EditableRule => {
		if (formType === "RAW") {
			return {
				raw: formRaw.trim(),
				type: "RAW",
				payload: "",
				proxy: "",
				options: "",
			};
		}
		const opts =
			NO_RESOLVE_TYPES.has(formType) && formNoResolve ? "no-resolve" : "";
		return {
			raw: "",
			type: formType,
			payload: formType === "MATCH" ? "" : formPayload.trim(),
			proxy: formProxy.trim(),
			options: opts,
		};
	};

	const handleSubmitRule = () => {
		const draft = buildDraftEditableRule();
		if (editingPos === null) {
			addMut.mutate(
				{
					rule: draft,
					position: formPosition,
					index: 0,
					close_matching_connections: closeMatchingOnSave,
				},
				{
					onSuccess: (res) => {
						setDrawerOpen(false);
						toast.success(
							res.closed_connections > 0
								? `规则已添加并热重载（已断开 ${res.closed_connections} 条匹配旧连接）`
								: "规则已添加并热重载生效",
						);
					},
					onError: (err) =>
						toast.error(isApiError(err) ? err.message : "添加规则失败"),
				},
			);
			return;
		}

		const nextRules = rules.map((r, idx) =>
			idx === editingPos ? draft : toEditableRule(r),
		);
		saveMut.mutate(
			{
				rules: nextRules,
				close_matching_connections: closeMatchingOnSave,
				match_rule: draft,
			},
			{
				onSuccess: (res) => {
					setDrawerOpen(false);
					toast.success(
						res.closed_connections > 0
							? `规则已更新并热重载（已断开 ${res.closed_connections} 条匹配旧连接）`
							: "规则已更新并热重载生效",
					);
				},
				onError: (err) =>
					toast.error(isApiError(err) ? err.message : "更新规则失败"),
			},
		);
	};

	const handleMoveStep = (pos: number, delta: -1 | 1) => {
		const nextPos = pos + delta;
		if (nextPos < 0 || nextPos >= rules.length) return;
		const nextRules = rules.map(toEditableRule);
		const [item] = nextRules.splice(pos, 1);
		nextRules.splice(nextPos, 0, item);
		saveMut.mutate(
			{
				rules: nextRules,
				close_matching_connections: false,
				match_rule: EMPTY_EDITABLE_RULE,
			},
			{
				onSuccess: () => toast.success("规则顺序已保存并热重载"),
				onError: (err) =>
					toast.error(isApiError(err) ? err.message : "调整顺序失败"),
			},
		);
	};

	const handleSaveReorder = () => {
		const nextRules = reorderItems.map(toEditableRule);
		saveMut.mutate(
			{
				rules: nextRules,
				close_matching_connections: false,
				match_rule: EMPTY_EDITABLE_RULE,
			},
			{
				onSuccess: () => toast.success("规则优先级排序已保存并热重载"),
				onError: (err) =>
					toast.error(isApiError(err) ? err.message : "保存排序失败"),
			},
		);
	};

	const handleResetReorder = () => {
		setReorderItems(
			rules.map((r, i) => ({
				...r,
				id: `${i}:${r.raw || formatRuleSummary(r)}`,
			})),
		);
	};

	// Undo over confirmation: hide rule immediately and commit Mihomo reload after undo window
	const handleDeleteRule = (pos: number) => {
		const removed = rules[pos];
		if (!removed) return;
		const summary = formatRuleSummary(removed);
		const snapshotRules = rules;

		scheduleUndoableAction({
			title: `已移除规则「${summary}」`,
			description: "5 秒后写入配置并热重载 Mihomo · 可随时撤销",
			undoneTitle: "已撤销删除分流规则",
			errorTitle: "删除规则失败，已恢复",
			durationMs: 5500,
			onOptimistic: () => {
				setPendingDeletePositions((prev) => new Set(prev).add(pos));
			},
			onUndo: () => {
				setPendingDeletePositions((prev) => {
					const next = new Set(prev);
					next.delete(pos);
					return next;
				});
			},
			onCommit: () => {
				const nextRules = snapshotRules
					.filter((_, idx) => idx !== pos)
					.map(toEditableRule);
				return new Promise((resolve, reject) => {
					saveMut.mutate(
						{
							rules: nextRules,
							close_matching_connections: true,
							match_rule: toEditableRule(removed),
						},
						{
							onSuccess: (res) => {
								setPendingDeletePositions((prev) => {
									const next = new Set(prev);
									next.delete(pos);
									return next;
								});
								if (res.closed_connections > 0) {
									toast.success(
										`已热重载配置并断开 ${res.closed_connections} 条旧连接`,
									);
								}
								resolve(res);
							},
							onError: (err) => reject(err),
						},
					);
				});
			},
		});
	};

	const handleToggleRule = (rule: gateway.RuleItem, disabled: boolean) => {
		if (rule.index < 0) {
			toast.error("该规则暂未与运行态索引对齐，请先刷新");
			return;
		}
		toggleMut.mutate(
			{
				index: rule.index,
				disabled,
				close_matching_connections: false,
			},
			{
				onSuccess: () =>
					toast.success(
						disabled
							? `已实时停用规则 ${rule.payload || rule.type}`
							: `已实时启用规则 ${rule.payload || rule.type}`,
					),
				onError: (err) =>
					toast.error(isApiError(err) ? err.message : "切换规则状态失败"),
			},
		);
	};

	const targetFilterOptions = useMemo(() => ["__all__", ...targets], [targets]);

	const showClaudeNotice =
		claudeGuardEnabled &&
		(formProxy === "Claude" ||
			formPayload.toLowerCase().includes("claude") ||
			formPayload.toLowerCase().includes("anthropic"));

	return (
		<Panel
			title="分流规则工作台"
			description={
				editable
					? `共 ${rules.length} 条规则 · 开关零断流实时生效；增删改与排序写入配置后约 1 秒热重载（自动备份回滚 + Claude 住宅隔离护栏）。`
					: `共 ${rules.length} 条规则 · 支持零断流实时启用/禁用（如需增删改写回配置，请启用 MIHOMO_CONFIG_PATH 挂载）。`
			}
		>
			<div className="space-y-4">
				{!loading && !editable && (
					<Alert variant="info">
						<AlertIcon />
						<AlertContent>
							<AlertTitle>只读配置模式</AlertTitle>
							<AlertDescription>
								当前仍可实时启用/禁用单条规则，但新增、修改、删除或排序需要后端配置可写的{" "}
								<code>MIHOMO_CONFIG_PATH</code>。
							</AlertDescription>
						</AlertContent>
					</Alert>
				)}

				<Toolbar
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<Tabs
								value={viewMode}
								onValueChange={(v) => setViewMode(v as "list" | "reorder")}
								variant="segment"
							>
								<TabsList aria-label="规则视图模式" wrapperClassName="w-auto">
									<TabsTrigger value="list" className="px-3 py-1 text-xs">
										列表编辑
									</TabsTrigger>
									<TabsTrigger
										value="reorder"
										disabled={!editable}
										className="px-3 py-1 text-xs"
									>
										<GripVertical className="mr-1 size-3" />
										拖拽排序
									</TabsTrigger>
								</TabsList>
							</Tabs>
							<Button
								variant="outline"
								size="sm"
								loading={fetching}
								onClick={onRefresh}
							>
								<RefreshCw className="size-3.5" />
								刷新
							</Button>
							<Button size="sm" disabled={!editable} onClick={openAddDrawer}>
								<Plus className="size-3.5" />
								新增规则
							</Button>
						</div>
					}
				>
					<SearchInput
						label="搜索分流规则"
						value={search}
						onClear={() => setSearch("")}
						onChange={(v) => setSearch(v)}
						placeholder="搜索域名、CIDR、RULE-SET 或策略组..."
						className="w-full min-w-[220px] max-w-sm"
					/>
					<div className="w-48">
						<Combobox
							value={targetFilter}
							onValueChange={setTargetFilter}
							filter={substringComboboxFilter}
						>
							<ComboboxTrigger className="h-10 min-w-0 rounded-xl px-3 text-xs">
								<ComboboxInput
									aria-label="按目标策略组筛选"
									placeholder="筛选策略组..."
								/>
							</ComboboxTrigger>
							<ComboboxContent>
								<ComboboxList>
									{targetFilterOptions.map((t) => (
										<ComboboxItem
											key={t}
											value={t}
											textValue={t === "__all__" ? "全部策略组" : t}
										>
											{t === "__all__" ? "全部策略组" : t}
										</ComboboxItem>
									))}
									<ComboboxEmpty>无匹配策略组</ComboboxEmpty>
								</ComboboxList>
							</ComboboxContent>
						</Combobox>
					</div>
				</Toolbar>

				{loading ? (
					<div className="space-y-2">
						{[0, 1, 2, 3, 4].map((k) => (
							<Skeleton key={k} className="h-14 w-full rounded-xl" />
						))}
					</div>
				) : viewMode === "reorder" ? (
					<div className="space-y-3">
						{reorderDirty && (
							<Alert variant="warning">
								<AlertIcon />
								<AlertContent>
									<AlertTitle>有未保存的规则优先级调整</AlertTitle>
									<AlertDescription>
										Mihomo
										按从上到下顺序匹配规则，确认后将写入配置文件并热重载生效。
									</AlertDescription>
									<AlertAction>
										<Button
											size="sm"
											loading={saveMut.isPending}
											onClick={handleSaveReorder}
										>
											<Save className="size-3.5" />
											保存排序并热重载
										</Button>
										<Button
											size="sm"
											variant="outline"
											disabled={saveMut.isPending}
											onClick={handleResetReorder}
										>
											<Undo2 className="size-3.5" />
											放弃修改
										</Button>
									</AlertAction>
								</AlertContent>
							</Alert>
						)}

						<SortableList
							items={reorderItems}
							onItemsChange={setReorderItems}
							label="Mihomo 分流规则优先级"
							getItemLabel={(item) => formatRuleSummary(item)}
						>
							{(items) => (
								<>
									<div className="mb-2 flex items-center justify-between text-muted-foreground text-xs">
										<span>
											拖拽左侧手柄或使用方向键调整优先级顺序（共 {items.length}{" "}
											条）
										</span>
										<SortableListUndo className="text-xs">
											撤销上一步
										</SortableListUndo>
									</div>
									<SortableListGroup className="max-h-[560px] space-y-1.5 overflow-y-auto pr-1">
										{items.map((item, idx) => (
											<SortableListItem key={item.id} id={item.id}>
												<SortableListHandle />
												<SortableListItemContent>
													<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
														<div className="flex min-w-0 flex-1 items-center gap-2">
															<span className="w-8 shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
																#{idx + 1}
															</span>
															<Badge
																tone="neutral"
																className="shrink-0 font-mono text-[10px]"
															>
																{item.type}
															</Badge>
															<span className="truncate font-medium font-mono">
																{item.type === "MATCH"
																	? "(默认兜底)"
																	: item.type === "RAW"
																		? item.raw
																		: item.payload}
															</span>
															{item.options && (
																<span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
																	{item.options}
																</span>
															)}
														</div>
														<StatusBadge
															tone={targetBadgeTone(item.proxy)}
															label={item.proxy || "RAW"}
															dot={false}
														/>
													</div>
												</SortableListItemContent>
											</SortableListItem>
										))}
									</SortableListGroup>
								</>
							)}
						</SortableList>
					</div>
				) : filteredRules.length === 0 ? (
					<EmptyState
						title="没有匹配的规则"
						description="尝试清空搜索条件或新增一条分流规则。"
						actions={
							<div className="flex flex-wrap items-center justify-center gap-2">
								{(search.trim() || targetFilter !== "__all__") && (
									<Button
										size="sm"
										variant="outline"
										onClick={() => {
											setSearch("");
											setTargetFilter("__all__");
										}}
									>
										重置筛选
									</Button>
								)}
								{editable && (
									<Button size="sm" onClick={openAddDrawer}>
										<Plus className="size-3.5" />
										新增规则
									</Button>
								)}
							</div>
						}
					/>
				) : (
					<div className="space-y-2">
						<div className="divide-y divide-border/70 rounded-2xl border border-border bg-card/30">
							{visibleRules.map((rule) => {
								const protectedClaude =
									claudeGuardEnabled && isProtectedClaudeRule(rule);
								const canToggle = rule.index >= 0 && !protectedClaude;
								const isMatch = rule.type === "MATCH";
								return (
									<div
										key={`${rule.pos}-${rule.raw || rule.payload}`}
										className={`flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs transition-colors hover:bg-muted/35 ${
											rule.disabled ? "opacity-55" : ""
										}`}
									>
										<div className="flex min-w-0 flex-1 items-center gap-2.5">
											<span className="w-8 shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
												#{rule.pos + 1}
											</span>
											<Tooltip
												content={
													protectedClaude
														? "受 Claude 住宅隔离保护，核心 Claude 规则禁止禁用"
														: rule.disabled
															? "实时启用此规则（不断流）"
															: "实时停用此规则（不断流）"
												}
											>
												<span className="inline-flex items-center">
													<Switch
														aria-label={`切换规则 ${rule.payload || rule.type}`}
														checked={!rule.disabled}
														disabled={!canToggle || toggleMut.isPending}
														onCheckedChange={(checked) =>
															handleToggleRule(rule, !checked)
														}
													/>
												</span>
											</Tooltip>
											<Badge
												tone="neutral"
												className="shrink-0 font-mono text-[10px]"
											>
												{rule.type}
											</Badge>
											<div className="min-w-0 flex-1">
												<div className="flex flex-wrap items-center gap-1.5">
													<span className="truncate font-medium font-mono">
														{isMatch
															? "(所有未命中流量)"
															: rule.type === "RAW"
																? rule.raw
																: rule.payload}
													</span>
													{rule.options && (
														<span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
															{rule.options}
														</span>
													)}
													{protectedClaude && (
														<Lock
															aria-label="Claude 住宅保护"
															className="size-3 shrink-0 text-success"
														/>
													)}
												</div>
											</div>
										</div>

										<div className="flex shrink-0 flex-wrap items-center gap-2">
											<StatusBadge
												tone={targetBadgeTone(rule.proxy)}
												label={rule.proxy || "RAW"}
											/>
											<Tooltip
												content={
													rule.hit_at && !rule.hit_at.startsWith("1970")
														? `最近命中: ${new Date(rule.hit_at).toLocaleString()}`
														: "尚无命中记录"
												}
											>
												<span className="min-w-[66px] text-right font-mono text-[11px] text-muted-foreground tabular-nums">
													命中 {rule.hit_count}
												</span>
											</Tooltip>
											{rule.size > 0 && (
												<span className="font-mono text-[11px] text-muted-foreground tabular-nums">
													({rule.size}条)
												</span>
											)}
											{editable && (
												<div className="flex items-center gap-0.5">
													<IconButton
														label="编辑规则"
														icon={<Pencil className="size-3.5" />}
														disabled={mutating}
														onClick={() => openEditDrawer(rule.pos)}
													/>
													<IconButton
														label="上移优先级"
														icon={<ArrowUp className="size-3.5" />}
														disabled={mutating || rule.pos === 0 || isMatch}
														onClick={() => handleMoveStep(rule.pos, -1)}
													/>
													<IconButton
														label="下移优先级"
														icon={<ArrowDown className="size-3.5" />}
														disabled={
															mutating ||
															rule.pos >= rules.length - 1 ||
															isMatch
														}
														onClick={() => handleMoveStep(rule.pos, 1)}
													/>
													<IconButton
														label="删除规则"
														icon={<Trash2 className="size-3.5" />}
														disabled={mutating || protectedClaude || isMatch}
														className="text-danger hover:text-danger"
														onClick={() => handleDeleteRule(rule.pos)}
													/>
												</div>
											)}
										</div>
									</div>
								);
							})}
						</div>
						{!showAllRows && filteredRules.length > 120 && (
							<div className="flex justify-center pt-1">
								<Button
									variant="outline"
									size="sm"
									onClick={() => setShowAllRows(true)}
								>
									展开全部 {filteredRules.length} 条规则
								</Button>
							</div>
						)}
					</div>
				)}
			</div>

			<Drawer
				open={drawerOpen}
				onOpenChange={setDrawerOpen}
				side="right"
				ariaLabel={editingPos === null ? "新增分流规则" : "编辑分流规则"}
				className="w-full max-w-md p-6"
			>
				<div className="flex items-start justify-between gap-2 border-border border-b pb-4">
					<div>
						<h3 className="font-semibold text-base">
							{editingPos === null
								? "新增分流规则"
								: `编辑规则 #${editingPos + 1}`}
						</h3>
						<p className="mt-1 text-muted-foreground text-xs">
							保存后自动校验语法与 Claude
							住宅隔离策略，随后原子写入配置并热重载。
						</p>
					</div>
				</div>

				<div className="mt-5 flex-1 space-y-4 overflow-y-auto pr-1">
					<Select
						label="规则类型"
						value={formType}
						onValueChange={setFormType}
						items={RULE_TYPE_OPTIONS}
					/>

					{formType === "RAW" ? (
						<Textarea
							label="完整规则表达式"
							description="用于复合逻辑规则（AND/OR/NOT/SUB-RULE）等高级格式。"
							rows={3}
							value={formRaw}
							onChange={(e) => setFormRaw(e.target.value)}
							placeholder="例如：AND,((DOMAIN,example.com),(DST-PORT,443)),国外"
							className="font-mono text-xs"
						/>
					) : (
						<>
							{formType !== "MATCH" && (
								<Field>
									<FieldLabel>
										{formType === "RULE-SET" ? "选择规则集" : "匹配条件"}
									</FieldLabel>
									{formType === "RULE-SET" && ruleSets.length > 0 ? (
										<Combobox
											value={formPayload}
											onValueChange={setFormPayload}
											filter={substringComboboxFilter}
										>
											<ComboboxTrigger className="h-10 rounded-xl px-3 text-sm">
												<ComboboxInput
													aria-label="选择 Rule Set"
													placeholder="搜索 rule-providers..."
												/>
											</ComboboxTrigger>
											<ComboboxContent>
												<ComboboxList>
													{ruleSets.map((rs) => (
														<ComboboxItem key={rs} value={rs} textValue={rs}>
															{rs}
														</ComboboxItem>
													))}
													<ComboboxEmpty>未找到匹配的规则集</ComboboxEmpty>
												</ComboboxList>
											</ComboboxContent>
										</Combobox>
									) : (
										<Input
											value={formPayload}
											onChange={(e) => setFormPayload(e.target.value)}
											placeholder={
												formType.includes("CIDR")
													? "例如：10.0.0.0/8"
													: formType === "GEOIP"
														? "例如：CN"
														: formType === "DST-PORT"
															? "例如：443"
															: "例如：example.com"
											}
											className="font-mono"
										/>
									)}
								</Field>
							)}

							<Field>
								<FieldLabel>目标策略组</FieldLabel>
								<Combobox
									value={formProxy}
									onValueChange={setFormProxy}
									filter={substringComboboxFilter}
								>
									<ComboboxTrigger className="h-10 rounded-xl px-3 text-sm">
										<ComboboxInput
											aria-label="选择目标策略组"
											placeholder="搜索策略组（DIRECT / 国外 / GPT...）"
										/>
									</ComboboxTrigger>
									<ComboboxContent>
										<ComboboxList>
											{targets.map((t) => (
												<ComboboxItem key={t} value={t} textValue={t}>
													{t}
												</ComboboxItem>
											))}
											<ComboboxEmpty>无匹配策略组</ComboboxEmpty>
										</ComboboxList>
									</ComboboxContent>
								</Combobox>
								<FieldDescription>
									受住宅隔离保护，非 Claude 业务不可直接指向住宅节点。
								</FieldDescription>
							</Field>

							{NO_RESOLVE_TYPES.has(formType) && (
								<div className="flex items-center justify-between rounded-xl border border-border px-3.5 py-2.5">
									<div>
										<p className="font-medium text-xs">no-resolve</p>
										<p className="text-[11px] text-muted-foreground">
											匹配 IP 规则时不触发远程 DNS 解析
										</p>
									</div>
									<Switch
										checked={formNoResolve}
										onCheckedChange={setFormNoResolve}
									/>
								</div>
							)}
						</>
					)}

					{editingPos === null && (
						<Select
							label="插入位置"
							value={formPosition}
							onValueChange={(v) =>
								setFormPosition(v as "top" | "before_match")
							}
							items={[
								{ value: "top", label: "置顶（最高优先级，立即覆盖后续规则）" },
								{ value: "before_match", label: "末尾（插在 MATCH 兜底之前）" },
							]}
						/>
					)}

					<div className="flex items-center justify-between rounded-xl border border-border px-3.5 py-2.5">
						<div>
							<p className="font-medium text-xs">保存后断开匹配旧连接</p>
							<p className="text-[11px] text-muted-foreground">
								自动关闭已建立的同域名/IP 活跃连接，使新策略立刻生效
							</p>
						</div>
						<Switch
							checked={closeMatchingOnSave}
							onCheckedChange={setCloseMatchingOnSave}
						/>
					</div>

					{showClaudeNotice && (
						<Alert variant="success">
							<AlertIcon>
								<ShieldCheck className="size-4" />
							</AlertIcon>
							<AlertContent>
								<AlertTitle>Claude 住宅隔离护栏</AlertTitle>
								<AlertDescription>
									涉及 Claude / Anthropic 的规则仅允许路由至 Claude（固定走住宅
									IP）、DIRECT 或 REJECT。
								</AlertDescription>
							</AlertContent>
						</Alert>
					)}
				</div>

				<div className="mt-5 flex justify-end gap-2 border-border border-t pt-4">
					<Button
						variant="outline"
						disabled={mutating}
						onClick={() => setDrawerOpen(false)}
					>
						取消
					</Button>
					<Button loading={mutating} onClick={handleSubmitRule}>
						保存并热重载
					</Button>
				</div>
			</Drawer>
		</Panel>
	);
}
