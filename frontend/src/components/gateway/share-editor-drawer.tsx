import { ChevronDown, ChevronRight, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
	Field,
	FieldDescription,
	FieldLabel,
	IconButton,
	SearchInput,
} from "@/components/layout-primitives";
import { Drawer } from "@/components/motion/drawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/client";
import type { gateway, subscription } from "@/lib/client.gen";
import { toast } from "@/lib/toast";
import {
	useCreateUserShare,
	useGatewayAvailableNodes,
	useUpdateUserShare,
} from "@/queries";

const NONE_SENTINEL = "__none__";
const BUILTIN_TEMPLATE_SENTINEL = "__builtin__";

const BOUND_SOURCE_OPTIONS = [
	{ value: NONE_SENTINEL, label: "不绑定远程账号" },
	{ value: "hysteria2", label: "Hysteria2 (10.0.10.2)" },
];

const QUICK_COUNTRIES = [
	{ code: "HK", label: "香港" },
	{ code: "JP", label: "日本" },
	{ code: "US", label: "美国" },
	{ code: "SG", label: "新加坡" },
	{ code: "TW", label: "台湾" },
] as const;

const QUICK_PLATFORMS = [
	{ key: "claude", label: "Claude" },
	{ key: "openai", label: "OpenAI" },
	{ key: "gemini", label: "Gemini" },
	{ key: "netflix", label: "Netflix" },
	{ key: "youtube", label: "YouTube" },
] as const;

const EMPTY_AVAILABLE_NODES: gateway.AvailableNodeItem[] = [];
const EMPTY_TEMPLATES: gateway.ClashTemplateItem[] = [];

type AssignMode = "none" | "manual" | "rules";

function detectAssignMode(share: gateway.UserShareItem | null): AssignMode {
	if (!share) return "none";
	if ((share.selected_nodes?.length ?? 0) > 0) return "manual";
	if (
		share.allow_all_nodes ||
		(share.include_subs?.length ?? 0) > 0 ||
		(share.countries?.length ?? 0) > 0 ||
		(share.platforms?.length ?? 0) > 0
	) {
		return "rules";
	}
	return "none";
}

function toggleItem(list: string[], value: string, checked: boolean): string[] {
	if (checked) {
		return list.includes(value) ? list : [...list, value];
	}
	return list.filter((x) => x !== value);
}

function formatSpeedKbps(kbps: number): string {
	if (!kbps || kbps <= 0) return "";
	if (kbps >= 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
	return `${kbps} KB/s`;
}

export function ShareEditorDrawer({
	open,
	onOpenChange,
	share,
	relays,
	subscriptions,
	templates = EMPTY_TEMPLATES,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	share: gateway.UserShareItem | null;
	relays: gateway.RelayEntryItem[];
	subscriptions: subscription.Subscription[];
	templates?: gateway.ClashTemplateItem[];
}) {
	const isEdit = Boolean(share);

	const [name, setName] = useState(share?.name ?? "");
	const [enabled, setEnabled] = useState(share?.enabled ?? true);
	const [assignMode, setAssignMode] = useState<AssignMode>(() =>
		detectAssignMode(share),
	);
	const [selectedNodes, setSelectedNodes] = useState<string[]>(
		share?.selected_nodes ?? [],
	);
	const [nodeSearch, setNodeSearch] = useState("");
	const [includeSubs, setIncludeSubs] = useState<string[]>(
		share?.include_subs ?? [],
	);
	const [countries, setCountries] = useState<string[]>(share?.countries ?? []);
	const [platforms, setPlatforms] = useState<string[]>(share?.platforms ?? []);
	const [allowAllNodes, setAllowAllNodes] = useState(
		share?.allow_all_nodes ?? false,
	);

	const defaultTemplateID = useMemo(
		() => templates.find((t) => t.is_default)?.id ?? "",
		[templates],
	);

	const [useRelay, setUseRelay] = useState(
		(share?.relay_mode || "relay") === "relay",
	);
	const [routeLANViaRelay, setRouteLANViaRelay] = useState(
		share?.route_lan_via_relay ?? false,
	);
	const [clashTemplateID, setClashTemplateID] = useState(
		share?.clash_template_id ?? defaultTemplateID,
	);

	// Advanced fields (collapsed by default)
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const [relayEntryIDs, setRelayEntryIDs] = useState<string[]>(
		share?.relay_entry_ids ?? [],
	);
	const [relayAuthOverride, setRelayAuthOverride] = useState("");
	const [clearAuthOverride, setClearAuthOverride] = useState(false);
	const [boundSource, setBoundSource] = useState(
		share?.bound_proxy_source || "",
	);
	const [boundAccount, setBoundAccount] = useState(
		share?.bound_proxy_account ?? "",
	);
	const [expiresAt, setExpiresAt] = useState(
		share?.expires_at ? share.expires_at.slice(0, 10) : "",
	);
	const [minSpeed, setMinSpeed] = useState(String(share?.min_speed_kbps ?? 0));
	const [maxLatency, setMaxLatency] = useState(
		String(share?.max_latency_ms ?? 0),
	);
	const [topN, setTopN] = useState(String(share?.top_n ?? 0));
	const [excludeName, setExcludeName] = useState(share?.exclude_name ?? "");
	const [remark, setRemark] = useState(share?.remark ?? "");

	const nodesQuery = useGatewayAvailableNodes(open);
	const createMut = useCreateUserShare();
	const updateMut = useUpdateUserShare();
	const isPending = createMut.isPending || updateMut.isPending;

	useEffect(() => {
		if (!open) return;
		setName(share?.name ?? "");
		setEnabled(share?.enabled ?? true);
		setAssignMode(detectAssignMode(share));
		setSelectedNodes(share?.selected_nodes ?? []);
		setNodeSearch("");
		setIncludeSubs(share?.include_subs ?? []);
		setCountries(share?.countries ?? []);
		setPlatforms(share?.platforms ?? []);
		setAllowAllNodes(share?.allow_all_nodes ?? false);
		setUseRelay((share?.relay_mode || "relay") === "relay");
		setRouteLANViaRelay(share?.route_lan_via_relay ?? false);
		setClashTemplateID(
			share ? (share.clash_template_id ?? "") : defaultTemplateID,
		);
		setAdvancedOpen(false);
		setRelayEntryIDs(share?.relay_entry_ids ?? []);
		setRelayAuthOverride("");
		setClearAuthOverride(false);
		setBoundSource(share?.bound_proxy_source || "");
		setBoundAccount(share?.bound_proxy_account ?? "");
		setExpiresAt(share?.expires_at ? share.expires_at.slice(0, 10) : "");
		setMinSpeed(String(share?.min_speed_kbps ?? 0));
		setMaxLatency(String(share?.max_latency_ms ?? 0));
		setTopN(String(share?.top_n ?? 0));
		setExcludeName(share?.exclude_name ?? "");
		setRemark(share?.remark ?? "");
	}, [open, share]);

	const availableNodes = nodesQuery.data?.nodes ?? EMPTY_AVAILABLE_NODES;

	const filteredNodes = useMemo(() => {
		const q = nodeSearch.trim().toLowerCase();
		if (!q) return availableNodes;
		return availableNodes.filter(
			(n) =>
				n.name.toLowerCase().includes(q) ||
				n.sub_name.toLowerCase().includes(q) ||
				n.country.toLowerCase().includes(q),
		);
	}, [availableNodes, nodeSearch]);

	const handleSelectAllFiltered = () => {
		const next = new Set(selectedNodes);
		for (const n of filteredNodes) {
			next.add(n.name);
		}
		setSelectedNodes(Array.from(next));
	};

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		if (
			assignMode === "rules" &&
			!allowAllNodes &&
			includeSubs.length === 0 &&
			countries.length === 0 &&
			platforms.length === 0
		) {
			toast.error(
				"请至少选择一个订阅 / 地区 / 解锁条件，或勾选「允许下发全部可用海外节点」",
			);
			return;
		}
		const finalSelectedNodes = assignMode === "manual" ? selectedNodes : [];
		const basePayload = {
			name: name.trim(),
			enabled,
			expires_at: expiresAt.trim(),
			relay_mode: useRelay ? "relay" : "direct",
			relay_entry_ids: relayEntryIDs,
			bound_proxy_source: boundSource.trim(),
			bound_proxy_account: boundAccount.trim(),
			include_subs: assignMode === "rules" ? includeSubs : [],
			exclude_subs: share?.exclude_subs ?? [],
			countries:
				assignMode === "rules" ? countries.map((c) => c.toUpperCase()) : [],
			platforms:
				assignMode === "rules" ? platforms.map((p) => p.toLowerCase()) : [],
			selected_nodes: finalSelectedNodes,
			allow_all_nodes: assignMode === "rules" ? allowAllNodes : false,
			min_speed_kbps: Math.max(0, Number.parseInt(minSpeed || "0", 10) || 0),
			max_latency_ms: Math.max(0, Number.parseInt(maxLatency || "0", 10) || 0),
			top_n: Math.max(0, Number.parseInt(topN || "0", 10) || 0),
			exclude_name: excludeName.trim(),
			route_lan_via_relay: useRelay ? routeLANViaRelay : false,
			clash_template_id: clashTemplateID,
			remark: remark.trim(),
		};

		if (share) {
			updateMut.mutate(
				{
					id: share.id,
					params: {
						...basePayload,
						relay_auth_override: relayAuthOverride.trim(),
						clear_relay_auth_override: clearAuthOverride,
					},
				},
				{
					onSuccess: () => {
						toast.success(`已更新「${basePayload.name}」的节点分配`);
						onOpenChange(false);
					},
					onError: (err) => {
						toast.error(isApiError(err) ? err.message : "保存失败");
					},
				},
			);
			return;
		}

		createMut.mutate(
			{
				...basePayload,
				relay_auth_override: relayAuthOverride.trim(),
			},
			{
				onSuccess: () => {
					toast.success(`已创建用户订阅「${basePayload.name}」`);
					onOpenChange(false);
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "创建失败");
				},
			},
		);
	};

	return (
		<Drawer
			open={open}
			onOpenChange={onOpenChange}
			ariaLabel={isEdit ? "分配用户节点" : "新建用户订阅"}
			className="w-[540px] max-w-[95vw]"
		>
			<div className="flex items-center justify-between border-border border-b px-5 py-4">
				<div>
					<h2 className="font-semibold text-base">
						{isEdit ? `分配节点 · ${share?.name}` : "新建用户与节点分配"}
					</h2>
					<p className="mt-0.5 text-muted-foreground text-xs">
						勾选要下发给该用户的海外节点；用户原有订阅链接保持不变
					</p>
				</div>
				<IconButton
					label="关闭"
					icon={<X className="size-4" />}
					onClick={() => onOpenChange(false)}
				/>
			</div>

			<form
				onSubmit={handleSubmit}
				className="flex flex-1 flex-col gap-4 overflow-y-auto p-5"
			>
				<div className="flex items-end gap-3">
					<div className="flex-1">
						<Field>
							<FieldLabel htmlFor="share-name">用户名称</FieldLabel>
							<Input
								id="share-name"
								value={name}
								onChange={(e) => setName(e.target.value)}
								placeholder="例如：张三、研发测试机"
								required
							/>
						</Field>
					</div>
					<div className="flex h-10 items-center gap-2 rounded-xl border border-border/70 px-3 text-xs">
						<span>启用</span>
						<Switch
							checked={enabled}
							onCheckedChange={(v) => setEnabled(Boolean(v))}
						/>
					</div>
				</div>

				<div className="space-y-3 rounded-xl border border-border/70 p-3.5">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span className="font-medium text-xs">海外节点分配</span>
						<div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
							<button
								type="button"
								className={`rounded-md px-2.5 py-1 transition-colors ${
									assignMode === "none"
										? "bg-background font-medium text-foreground shadow-xs"
										: "text-muted-foreground hover:text-foreground"
								}`}
								onClick={() => setAssignMode("none")}
							>
								不分配海外节点
							</button>
							<button
								type="button"
								className={`rounded-md px-2.5 py-1 transition-colors ${
									assignMode === "manual"
										? "bg-background font-medium text-foreground shadow-xs"
										: "text-muted-foreground hover:text-foreground"
								}`}
								onClick={() => setAssignMode("manual")}
							>
								勾选具体节点
								{selectedNodes.length > 0 ? ` (${selectedNodes.length})` : ""}
							</button>
							<button
								type="button"
								className={`rounded-md px-2.5 py-1 transition-colors ${
									assignMode === "rules"
										? "bg-background font-medium text-foreground shadow-xs"
										: "text-muted-foreground hover:text-foreground"
								}`}
								onClick={() => setAssignMode("rules")}
							>
								按订阅/地区
							</button>
						</div>
					</div>

					{assignMode === "none" ? (
						<div className="rounded-xl border border-border/60 bg-muted/30 p-3 text-muted-foreground text-xs">
							当前仅下发该用户的遵义 Hysteria2
							中转入口，不额外分配海外测活节点。如需分配海外节点，请切换到「勾选具体节点」或「按订阅/地区」。
						</div>
					) : assignMode === "rules" ? (
						<div className="space-y-3 pt-1">
							<div className="flex items-center justify-between rounded-xl border border-border/70 bg-muted/20 px-3 py-2 text-xs">
								<div>
									<p className="font-medium text-foreground">
										允许下发全部可用海外节点
									</p>
									<p className="text-[11px] text-muted-foreground">
										勾选后不再限制订阅与地区，同步后所有测活节点均下发给该用户
									</p>
								</div>
								<Checkbox
									aria-label="允许下发全部可用海外节点"
									checked={allowAllNodes}
									onCheckedChange={(v) => setAllowAllNodes(Boolean(v))}
								/>
							</div>
							{subscriptions.length > 0 && (
								<div className="space-y-1.5">
									<p className="text-[11px] text-muted-foreground">
										节点来源订阅（全不选 = 从所有可用订阅聚合）：
									</p>
									<div className="flex flex-wrap gap-1.5">
										{subscriptions.map((sub) => {
											const active = includeSubs.includes(sub.name);
											return (
												<div
													key={sub.id}
													className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
														active
															? "border-primary bg-primary/10 text-foreground"
															: "border-border/70 hover:bg-muted/40"
													}`}
												>
													<Checkbox
														checked={active}
														label={sub.name}
														onCheckedChange={(v) =>
															setIncludeSubs((prev) =>
																toggleItem(prev, sub.name, Boolean(v)),
															)
														}
													/>
												</div>
											);
										})}
									</div>
								</div>
							)}

							<div className="space-y-1.5">
								<p className="text-[11px] text-muted-foreground">
									常用地区筛选（全不选 = 不限地区）：
								</p>
								<div className="flex flex-wrap gap-1.5">
									{QUICK_COUNTRIES.map((c) => {
										const active = countries.includes(c.code);
										return (
											<button
												key={c.code}
												type="button"
												onClick={() =>
													setCountries((prev) =>
														toggleItem(prev, c.code, !active),
													)
												}
												className={`rounded-lg border px-2.5 py-1 text-xs transition-colors ${
													active
														? "border-primary bg-primary/10 font-medium text-foreground"
														: "border-border/70 text-muted-foreground hover:bg-muted/40"
												}`}
											>
												{c.label} ({c.code})
											</button>
										);
									})}
								</div>
							</div>

							<div className="space-y-1.5">
								<p className="text-[11px] text-muted-foreground">
									解锁能力要求（可选）：
								</p>
								<div className="flex flex-wrap gap-1.5">
									{QUICK_PLATFORMS.map((p) => {
										const active = platforms.includes(p.key);
										return (
											<button
												key={p.key}
												type="button"
												onClick={() =>
													setPlatforms((prev) =>
														toggleItem(prev, p.key, !active),
													)
												}
												className={`rounded-lg border px-2.5 py-1 text-xs transition-colors ${
													active
														? "border-primary bg-primary/10 font-medium text-foreground"
														: "border-border/70 text-muted-foreground hover:bg-muted/40"
												}`}
											>
												{p.label}
											</button>
										);
									})}
								</div>
							</div>
						</div>
					) : (
						<div className="space-y-2.5 pt-1">
							<div className="flex items-center gap-2">
								<SearchInput
									label="搜索可用节点"
									className="h-8 max-w-none flex-1 text-xs"
									value={nodeSearch}
									onChange={(v) => setNodeSearch(v)}
									onClear={() => setNodeSearch("")}
									placeholder="搜索节点名、订阅或地区代码 (如 HK / JP)"
								/>
								<Button
									type="button"
									size="sm"
									variant="outline"
									className="h-8 px-2.5 text-xs"
									onClick={handleSelectAllFiltered}
									disabled={filteredNodes.length === 0}
								>
									全选当前
								</Button>
								<Button
									type="button"
									size="sm"
									variant="outline"
									className="h-8 px-2.5 text-xs"
									onClick={() => setSelectedNodes([])}
									disabled={selectedNodes.length === 0}
								>
									清空
								</Button>
							</div>

							<div className="max-h-60 space-y-1 overflow-y-auto rounded-lg border border-border/60 bg-background p-1.5">
								{nodesQuery.isLoading ? (
									<p className="p-3 text-center text-muted-foreground text-xs">
										正在加载已测活节点...
									</p>
								) : filteredNodes.length === 0 ? (
									<p className="p-3 text-center text-muted-foreground text-xs">
										未匹配到可用节点
									</p>
								) : (
									filteredNodes.map((n) => {
										const checked = selectedNodes.includes(n.name);
										const spd = formatSpeedKbps(n.speed_kbps);
										return (
											<div
												key={n.name}
												className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted/50"
											>
												<Checkbox
													className="min-w-0 flex-1"
													checked={checked}
													label={n.name}
													onCheckedChange={(v) =>
														setSelectedNodes((prev) =>
															toggleItem(prev, n.name, Boolean(v)),
														)
													}
												/>
												<span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
													{n.country && (
														<Badge tone="neutral" className="text-[10px]">
															{n.country}
														</Badge>
													)}
													{n.latency_ms > 0 && <span>{n.latency_ms}ms</span>}
													{spd && <span>{spd}</span>}
												</span>
											</div>
										);
									})
								)}
							</div>
						</div>
					)}
				</div>

				<div className="space-y-3 rounded-xl border border-border/70 p-3.5 text-xs">
					<Select
						label="Clash 配置模板"
						value={clashTemplateID || BUILTIN_TEMPLATE_SENTINEL}
						onValueChange={(v) => {
							if (!v) return;
							setClashTemplateID(v === BUILTIN_TEMPLATE_SENTINEL ? "" : v);
						}}
						items={[
							{
								value: BUILTIN_TEMPLATE_SENTINEL,
								label: "内置智能分流（自动按地区 / AI / 流媒体分组）",
							},
							...templates.map((t) => ({
								value: t.id,
								label: t.is_default ? `${t.name}（默认）` : t.name,
							})),
						]}
					/>
					<p className="text-[11px] text-muted-foreground">
						{clashTemplateID
							? "将按所选 Clash YAML 模板的代理组与分流规则下发（占位符自动替换为下方启用节点）。"
							: "使用内置智能模板，自动生成按国家、AI 服务与流媒体拆分的策略组。"}
					</p>

					{!isEdit && (
						<Field className="border-border/50 border-t pt-2.5">
							<FieldLabel htmlFor="share-new-account">
								Hysteria2 账号名（可选）
							</FieldLabel>
							<Input
								id="share-new-account"
								value={boundAccount}
								onChange={(e) => setBoundAccount(e.target.value)}
								placeholder="留空自动生成英文账号与随机密码（如 zhaoyinqi）"
							/>
							<FieldDescription>
								创建后 NodePlane 会自动签发 Hysteria2 连接凭据，10.0.10.2
								认证服务即时生效。
							</FieldDescription>
						</Field>
					)}
				</div>

				<div className="space-y-2.5 rounded-xl border border-border/70 p-3.5 text-xs">
					<div className="flex items-center justify-between">
						<div>
							<p className="font-medium">经遵义中转出海</p>
							<p className="text-[11px] text-muted-foreground">
								为用户分配遵义 Hysteria2 入口作为前置中转或直接出海节点
							</p>
						</div>
						<Switch
							checked={useRelay}
							onCheckedChange={(v) => setUseRelay(Boolean(v))}
						/>
					</div>

					{useRelay && relays.length > 0 && (
						<div className="space-y-1.5 border-border/50 border-t pt-2.5">
							<p className="font-medium text-[11px] text-muted-foreground">
								可用中转入口（全不选 = 允许使用全部已启用入口）
							</p>
							<div className="grid grid-cols-1 gap-1.5">
								{relays.map((r) => (
									<div
										key={r.id}
										className="flex items-center justify-between rounded-lg border border-border/60 px-2.5 py-1.5 text-xs"
									>
										<Checkbox
											checked={relayEntryIDs.includes(r.id)}
											label={r.name}
											onCheckedChange={(v) =>
												setRelayEntryIDs((prev) =>
													toggleItem(prev, r.id, Boolean(v)),
												)
											}
										/>
										<span className="font-mono text-[11px] text-muted-foreground">
											{r.server}:{r.port}
										</span>
									</div>
								))}
							</div>
						</div>
					)}

					{useRelay && !clashTemplateID && (
						<div className="flex items-center justify-between border-border/50 border-t pt-2.5">
							<div>
								<p className="font-medium">允许访问公司内网</p>
								<p className="text-[11px] text-muted-foreground">
									内置模板下自动附带 rhzy.ai / rhdata.cn
									及内网网段走遵义中转规则
								</p>
							</div>
							<Switch
								checked={routeLANViaRelay}
								onCheckedChange={(v) => setRouteLANViaRelay(Boolean(v))}
							/>
						</div>
					)}
				</div>

				<div className="rounded-xl border border-border/60">
					<button
						type="button"
						onClick={() => setAdvancedOpen((v) => !v)}
						className="flex w-full items-center justify-between px-3.5 py-2.5 font-medium text-muted-foreground text-xs hover:text-foreground"
					>
						<span>高级设置（中转入口微调 / 限速过滤 / 绑定统计）</span>
						{advancedOpen ? (
							<ChevronDown className="size-3.5" />
						) : (
							<ChevronRight className="size-3.5" />
						)}
					</button>

					{advancedOpen && (
						<div className="space-y-3 border-border/60 border-t p-3.5">
							<Field>
								<FieldLabel htmlFor="share-auth-override">
									Hysteria2 认证凭据覆盖
								</FieldLabel>
								<Input
									id="share-auth-override"
									type="password"
									value={relayAuthOverride}
									onChange={(e) => setRelayAuthOverride(e.target.value)}
									placeholder={
										share?.has_relay_auth_override
											? "已配置专属凭据，留空保持不变"
											: "例如 userId:password"
									}
									disabled={clearAuthOverride}
								/>
								{share?.has_relay_auth_override && (
									<Checkbox
										className="mt-1 text-muted-foreground text-xs"
										checked={clearAuthOverride}
										label="清除专属凭据并回退默认凭据"
										onCheckedChange={(v) => setClearAuthOverride(Boolean(v))}
									/>
								)}
							</Field>

							<div className="grid grid-cols-2 gap-3">
								<Select
									label="关联统计来源"
									value={boundSource || NONE_SENTINEL}
									onValueChange={(v) => {
										if (!v) return;
										setBoundSource(v === NONE_SENTINEL ? "" : v);
									}}
									items={BOUND_SOURCE_OPTIONS}
								/>
								<Field>
									<FieldLabel htmlFor="share-bound-account">
										关联统计账号
									</FieldLabel>
									<Input
										id="share-bound-account"
										value={boundAccount}
										onChange={(e) => setBoundAccount(e.target.value)}
										placeholder="如 dusong / admin"
									/>
								</Field>
							</div>

							<div className="grid grid-cols-3 gap-2.5">
								<Field>
									<FieldLabel htmlFor="share-min-speed">
										最低速度 KB/s
									</FieldLabel>
									<Input
										id="share-min-speed"
										type="number"
										min={0}
										value={minSpeed}
										onChange={(e) => setMinSpeed(e.target.value)}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="share-max-lat">最大延迟 ms</FieldLabel>
									<Input
										id="share-max-lat"
										type="number"
										min={0}
										value={maxLatency}
										onChange={(e) => setMaxLatency(e.target.value)}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="share-top-n">最多节点数</FieldLabel>
									<Input
										id="share-top-n"
										type="number"
										min={0}
										value={topN}
										onChange={(e) => setTopN(e.target.value)}
									/>
								</Field>
							</div>

							<div className="grid grid-cols-2 gap-3">
								<Field>
									<FieldLabel htmlFor="share-expires">过期日期</FieldLabel>
									<Input
										id="share-expires"
										type="date"
										value={expiresAt}
										onChange={(e) => setExpiresAt(e.target.value)}
									/>
								</Field>
								<Field>
									<FieldLabel htmlFor="share-exclude-name">
										排除节点正则
									</FieldLabel>
									<Input
										id="share-exclude-name"
										value={excludeName}
										onChange={(e) => setExcludeName(e.target.value)}
										placeholder="如 剩余|过期"
									/>
								</Field>
							</div>

							<Field>
								<FieldLabel htmlFor="share-remark">备注</FieldLabel>
								<Input
									id="share-remark"
									value={remark}
									onChange={(e) => setRemark(e.target.value)}
								/>
								<FieldDescription>
									同步用户重新同步时不会覆盖这里的节点分配设置
								</FieldDescription>
							</Field>
						</div>
					)}
				</div>

				<div className="mt-auto flex items-center justify-end gap-2 border-border border-t pt-4">
					<Button
						type="button"
						variant="outline"
						onClick={() => onOpenChange(false)}
					>
						取消
					</Button>
					<Button type="submit" loading={isPending}>
						{isEdit ? "保存分配" : "创建用户"}
					</Button>
				</div>
			</form>
		</Drawer>
	);
}
