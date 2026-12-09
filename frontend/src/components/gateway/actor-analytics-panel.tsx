import { ChevronDown, ChevronRight, Pencil, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
	Panel,
	SearchInput,
	StatusBadge,
} from "@/components/layout-primitives";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { RequestError } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import type { gateway } from "@/lib/client.gen";
import { formatBytes } from "@/lib/format";
import { useTrafficActorDetail, useTrafficActors } from "@/queries";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeTime(iso: string): string {
	if (!iso) return "—";
	const diff = (Date.now() - new Date(iso).getTime()) / 1_000;
	if (Number.isNaN(diff) || diff < 0) return "刚刚";
	if (diff < 10) return "刚刚";
	if (diff < 60) return `${Math.round(diff)}秒前`;
	if (diff < 3_600) return `${Math.round(diff / 60)}分钟前`;
	if (diff < 86_400) return `${Math.round(diff / 3_600)}小时前`;
	return `${Math.round(diff / 86_400)}天前`;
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

const CATEGORY_TONE: Record<
	string,
	"info" | "neutral" | "warning" | "success"
> = {
	AI: "info",
	办公: "info",
	开发: "neutral",
	影音: "warning",
	社交: "info",
	搜索: "success",
	购物: "success",
	金融: "warning",
	国内直连: "neutral",
};

function catTone(c: string) {
	return CATEGORY_TONE[c] ?? "neutral";
}

function bytesOrDash(b: number): string {
	return b > 0 ? formatBytes(b) : "—";
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ActorAnalyticsPanelProps {
	range: string;
	selectedActor: { kind: string; key: string } | null;
	onSelectActor: (actor: { kind: string; key: string } | null) => void;
	onEditDeviceAlias?: (ip: string, site?: string) => void;
}

interface BrandGroup {
	brand: string;
	category: string;
	hits: number;
	upload_bytes: number;
	download_bytes: number;
	total_bytes: number;
	last_seen_at: string;
	subdomains: gateway.SiteVisitSummary[];
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const EMPTY_ACTORS: gateway.ActorSummary[] = [];

export function ActorAnalyticsPanel({
	range,
	selectedActor,
	onSelectActor,
	onEditDeviceAlias,
}: ActorAnalyticsPanelProps) {
	const [listSearch, setListSearch] = useState("");
	const [listKind, setListKind] = useState("");

	const actorsQuery = useTrafficActors({
		Range: range,
		Kind: listKind,
		Search: listSearch,
	});

	const actors = Array.isArray(actorsQuery.data?.actors)
		? actorsQuery.data.actors
		: EMPTY_ACTORS;

	// Auto-select first
	useEffect(() => {
		if (!selectedActor && actors.length > 0) {
			onSelectActor({ kind: actors[0].kind, key: actors[0].key });
		}
	}, [selectedActor, actors, onSelectActor]);

	const onlineCount = actors.filter((a) => a.online).length;

	return (
		<Panel
			title="按人分析 · 用户与设备访问画像"
			description="点击左侧任意人员或内网设备，查看其此刻正在访问的网站、历史访问域名排行、类别偏好与 24 小时活跃时段。"
		>
			<div className="space-y-3">
				{/* Top controls */}
				<div className="flex flex-wrap items-center gap-2">
					<SearchInput
						label="搜索人员或设备"
						placeholder="搜索人员或设备"
						value={listSearch}
						onChange={(v) => setListSearch(v)}
						onClear={() => setListSearch("")}
						className="w-48"
					/>
					<Tabs
						value={listKind || "all"}
						onValueChange={(v) => setListKind(v === "all" ? "" : v)}
						variant="pill"
					>
						<TabsList aria-label="类型筛选">
							<TabsTrigger value="all">全部</TabsTrigger>
							<TabsTrigger value="proxy_account">远程用户</TabsTrigger>
							<TabsTrigger value="lan_device">内网设备</TabsTrigger>
						</TabsList>
					</Tabs>
					<span className="text-muted-foreground text-xs">
						在线 {onlineCount} / 共 {actors.length}
					</span>
				</div>

				{/* Master-Detail */}
				<div className="grid gap-4 lg:grid-cols-[310px_minmax(0,1fr)]">
					{/* Left column – actor list */}
					<div className="max-h-[720px] space-y-1.5 overflow-y-auto pr-1">
						{actorsQuery.isLoading ? (
							[0, 1, 2, 3, 4].map((key) => (
								<Skeleton key={key} className="h-20 w-full rounded-xl" />
							))
						) : actorsQuery.isError ? (
							<RequestError
								compact
								title="人员与设备列表加载失败"
								onRetry={() => void actorsQuery.refetch()}
								retrying={actorsQuery.isFetching}
							/>
						) : actors.length === 0 ? (
							<EmptyState
								title={
									listSearch.trim() || listKind
										? "没有匹配的人员或设备"
										: "当前范围无人员或设备数据"
								}
								action={
									listSearch.trim() || listKind ? (
										<Button
											size="sm"
											variant="outline"
											onClick={() => {
												setListSearch("");
												setListKind("");
											}}
										>
											重置筛选
										</Button>
									) : undefined
								}
							/>
						) : (
							actors.map((a) => {
								const isSelected =
									selectedActor?.kind === a.kind &&
									selectedActor?.key === a.key;
								return (
									<button
										key={`${a.kind}:${a.key}`}
										type="button"
										className={`w-full rounded-xl border p-3 text-left transition-colors ${
											isSelected
												? "border-primary bg-primary/5"
												: "border-border/60 hover:bg-muted/50"
										}`}
										onClick={() => onSelectActor({ kind: a.kind, key: a.key })}
									>
										<div className="flex items-center gap-2">
											<span
												aria-hidden="true"
												className={`size-2 shrink-0 rounded-full ${
													a.online ? "bg-emerald-500" : "bg-muted-foreground/40"
												}`}
											/>
											<span className="truncate font-bold text-sm">
												{a.display_name || a.key}
											</span>
											<Badge tone="neutral" className="shrink-0 text-[10px]">
												{a.site ||
													(a.kind === "proxy_account"
														? "远程用户"
														: "内网设备")}
											</Badge>
										</div>
										<p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
											{a.key}
										</p>
										<div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
											<span className="text-muted-foreground tabular-nums">
												{a.range_bytes > 0
													? formatBytes(a.range_bytes)
													: `${a.range_hits} 次`}
											</span>
											{(a.top_categories ?? []).slice(0, 2).map((c) => (
												<Badge
													key={c}
													tone={catTone(c)}
													className="px-1.5 py-0.5 text-[10px]"
												>
													{c}
												</Badge>
											))}
										</div>
										{a.current_host && (
											<p className="mt-1 truncate text-[11px] text-primary">
												正在访问: {a.current_brand || a.current_host}
											</p>
										)}
									</button>
								);
							})
						)}
					</div>

					{/* Right column – detail */}
					<ActorDetail
						kind={selectedActor?.kind ?? ""}
						actorKey={selectedActor?.key ?? ""}
						range={range}
						enabled={selectedActor !== null}
						onEditDeviceAlias={onEditDeviceAlias}
					/>
				</div>
			</div>
		</Panel>
	);
}

// ---------------------------------------------------------------------------
// Detail sub-component
// ---------------------------------------------------------------------------

function ActorDetail({
	kind,
	actorKey,
	range,
	enabled,
	onEditDeviceAlias,
}: {
	kind: string;
	actorKey: string;
	range: string;
	enabled: boolean;
	onEditDeviceAlias?: (ip: string, site?: string) => void;
}) {
	const {
		data: detail,
		isLoading,
		isError,
		isFetching,
		refetch,
	} = useTrafficActorDetail(kind, actorKey, range, enabled);

	const [siteMode, setSiteMode] = useState<"brand" | "flat">("brand");
	const [siteSort, setSiteSort] = useState<"bytes" | "hits">("bytes");
	const [siteSearch, setSiteSearch] = useState("");
	const [catFilter, setCatFilter] = useState("");
	const [expandedBrands, setExpandedBrands] = useState<Set<string>>(new Set());

	// Reset local state when actor changes
	useEffect(() => {
		setSiteSearch("");
		setCatFilter("");
		setExpandedBrands(new Set());
	}, [kind, actorKey]);

	const hasAnyBytes = (detail?.top_sites ?? []).some((s) => s.total_bytes > 0);
	useEffect(() => {
		setSiteSort(hasAnyBytes ? "bytes" : "hits");
	}, [kind, actorKey, hasAnyBytes]);

	if (!enabled) {
		return (
			<EmptyState
				title="请在左侧选择人员或设备"
				icon={<Search className="size-5" />}
			/>
		);
	}

	if (isError && !detail) {
		return (
			<RequestError
				compact
				title="访问画像加载失败"
				onRetry={() => void refetch()}
				retrying={isFetching}
			/>
		);
	}

	if (isLoading || !detail) {
		return (
			<div className="space-y-4">
				<Skeleton className="h-28 w-full rounded-xl" />
				<Skeleton className="h-40 w-full rounded-xl" />
				<Skeleton className="h-56 w-full rounded-xl" />
			</div>
		);
	}

	const actor = detail.actor;
	const liveSessions = detail.live_sessions ?? [];
	const categories = detail.categories ?? [];
	const heatmap = detail.hourly_heatmap ?? [];
	const topSites = detail.top_sites ?? [];
	const ipTrail = detail.ip_trail ?? [];

	return (
		<div className="space-y-5">
			{/* Header card */}
			<div className="rounded-xl border border-border p-4">
				<div className="flex items-start justify-between gap-2">
					<div className="min-w-0">
						<h3 className="truncate font-bold text-lg">
							{actor.display_name || actor.key}
						</h3>
						<p className="truncate font-mono text-muted-foreground text-xs">
							{actor.key}
						</p>
						<div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
							{actor.site && <Badge tone="neutral">{actor.site}</Badge>}
							<StatusBadge
								tone={actor.online ? "success" : "neutral"}
								label={
									actor.online
										? actor.online_count > 1
											? `在线 (${actor.online_count})`
											: "在线"
										: "离线"
								}
							/>
							<span className="tabular-nums">
								{formatBytes(actor.range_bytes)}
							</span>
							<span className="text-muted-foreground">
								最后活跃 {fmtDateTime(actor.last_active_at)}
							</span>
						</div>
					</div>
					{kind === "lan_device" && onEditDeviceAlias && (
						<Button
							variant="outline"
							size="sm"
							onClick={() => onEditDeviceAlias(actor.key, actor.site)}
						>
							<Pencil className="size-3.5" />
							编辑备注
						</Button>
					)}
				</div>
			</div>

			{/* Section 1 — Live sessions */}
			<Section title="正在访问的网站（实时）">
				{liveSessions.length === 0 ? (
					<p className="py-3 text-center text-muted-foreground text-xs">
						当前暂无活跃网站连接
					</p>
				) : (
					<div className="flex flex-wrap gap-2">
						{liveSessions.map((s) => (
							<div
								key={`${s.actor_key}:${s.host}`}
								className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs"
							>
								<div className="min-w-0">
									<p className="truncate font-medium">{s.brand || s.host}</p>
									{s.brand && (
										<p className="truncate font-mono text-[10px] text-muted-foreground">
											{s.host}
										</p>
									)}
								</div>
								{s.category && (
									<Badge
										tone={catTone(s.category)}
										className="shrink-0 text-[10px]"
									>
										{s.category}
									</Badge>
								)}
								<span className="shrink-0 text-muted-foreground">
									{s.outbound || (s.instances ?? []).join(", ") || ""}
								</span>
								<span className="shrink-0 text-muted-foreground tabular-nums">
									{s.download + s.upload > 0
										? `↓${formatBytes(s.download)} ↑${formatBytes(s.upload)}`
										: `${s.hits} 次`}
								</span>
								<span className="shrink-0 text-muted-foreground">
									{relativeTime(s.started_at || s.last_seen_at)}
								</span>
							</div>
						))}
					</div>
				)}
			</Section>

			{/* Section 2 — Category + Heatmap */}
			<div className="grid gap-4 xl:grid-cols-2">
				<Section title="访问类别占比">
					{categories.length === 0 ? (
						<p className="py-3 text-center text-muted-foreground text-xs">
							暂无类别数据
						</p>
					) : (
						<div className="space-y-2">
							{categories.map((c) => (
								<div key={c.category} className="flex items-center gap-2">
									<Badge
										tone={catTone(c.category)}
										className="w-16 justify-center text-[10px]"
									>
										{c.category}
									</Badge>
									<div className="relative h-3.5 flex-1 overflow-hidden rounded-full bg-muted/60">
										<div
											className="absolute inset-y-0 left-0 rounded-full bg-primary/75 transition-all"
											style={{ width: `${Math.max(4, c.pct ?? 0)}%` }}
										/>
									</div>
									<span className="w-12 text-right text-muted-foreground text-xs tabular-nums">
										{(c.pct ?? 0).toFixed(1)}%
									</span>
									<span className="w-16 text-right text-[11px] text-muted-foreground tabular-nums">
										{c.bytes > 0 ? formatBytes(c.bytes) : `${c.hits} 次`}
									</span>
								</div>
							))}
						</div>
					)}
				</Section>

				<Section title="24h 活跃时段分布">
					<HeatmapBars heatmap={heatmap} />
				</Section>
			</div>

			{/* Section 3 — Top sites */}
			<TopSitesSection
				topSites={topSites}
				siteMode={siteMode}
				setSiteMode={setSiteMode}
				siteSort={siteSort}
				setSiteSort={setSiteSort}
				siteSearch={siteSearch}
				setSiteSearch={setSiteSearch}
				catFilter={catFilter}
				setCatFilter={setCatFilter}
				expandedBrands={expandedBrands}
				setExpandedBrands={setExpandedBrands}
				categories={categories}
			/>

			{/* Section 4 — IP trail */}
			{ipTrail.length > 0 && (
				<Section title="来源 IP 与接入轨迹">
					<div className="space-y-2">
						{ipTrail.map((t) => (
							<div
								key={t.ip}
								className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs"
							>
								<span className="font-mono">{t.ip}</span>
								<Badge tone={t.is_public ? "info" : "neutral"}>
									{t.is_public ? "公网" : "内网"}
								</Badge>
								<span className="text-muted-foreground">{t.region || "—"}</span>
								<StatusBadge
									tone={t.active ? "success" : "neutral"}
									label={t.active ? "活跃" : "离线"}
								/>
								{(t.instances ?? []).map((inst) => (
									<Badge key={inst} tone="neutral">
										{inst}
									</Badge>
								))}
								<span className="ml-auto text-muted-foreground tabular-nums">
									{t.first_seen
										? `${fmtDateTime(t.first_seen)} → ${fmtDateTime(t.last_seen)}`
										: `最后活跃 ${fmtDateTime(t.last_seen)}`}
								</span>
							</div>
						))}
					</div>
				</Section>
			)}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Section wrapper
// ---------------------------------------------------------------------------

function Section({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<div className="rounded-xl border border-border">
			<h4 className="border-border border-b px-4 py-2.5 font-semibold text-xs">
				{title}
			</h4>
			<div className="p-4">{children}</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// 24h heatmap bars
// ---------------------------------------------------------------------------

function HeatmapBars({ heatmap }: { heatmap: gateway.HourBucket[] }) {
	// Fill all 24 hours
	const buckets = useMemo(() => {
		const map = new Map<number, gateway.HourBucket>();
		for (const h of heatmap) map.set(h.hour, h);
		return Array.from(
			{ length: 24 },
			(_, i) => map.get(i) ?? { hour: i, hits: 0, bytes: 0 },
		);
	}, [heatmap]);

	const maxHits = Math.max(1, ...buckets.map((b) => b.hits));

	return (
		<div className="flex h-32 items-end gap-px">
			{buckets.map((b) => {
				const pct = Math.max(4, Math.round((b.hits / maxHits) * 100));
				return (
					<div
						key={b.hour}
						className="group relative flex flex-1 flex-col items-center"
						style={{ height: "100%" }}
					>
						<div className="flex w-full flex-1 items-end">
							<div
								className="w-full rounded-t bg-primary/30 transition-colors group-hover:bg-primary/50"
								style={{ height: `${pct}%` }}
								title={`${String(b.hour).padStart(2, "0")}:00 · ${b.hits} 次 · ${formatBytes(b.bytes)}`}
							/>
						</div>
						<span className="mt-1 text-[9px] text-muted-foreground leading-none">
							{String(b.hour).padStart(2, "0")}
						</span>
					</div>
				);
			})}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Top sites section
// ---------------------------------------------------------------------------

function TopSitesSection({
	topSites,
	siteMode,
	setSiteMode,
	siteSort,
	setSiteSort,
	siteSearch,
	setSiteSearch,
	catFilter,
	setCatFilter,
	expandedBrands,
	setExpandedBrands,
	categories,
}: {
	topSites: gateway.SiteVisitSummary[];
	siteMode: "brand" | "flat";
	setSiteMode: (m: "brand" | "flat") => void;
	siteSort: "bytes" | "hits";
	setSiteSort: (s: "bytes" | "hits") => void;
	siteSearch: string;
	setSiteSearch: (s: string) => void;
	catFilter: string;
	setCatFilter: (c: string) => void;
	expandedBrands: Set<string>;
	setExpandedBrands: (s: Set<string>) => void;
	categories: gateway.CategoryBreakdown[];
}) {
	const topCats = useMemo(
		() => categories.filter((c) => c.pct >= 1).map((c) => c.category),
		[categories],
	);

	// Brand-grouped data
	const brandGroups = useMemo(() => {
		const map = new Map<string, BrandGroup>();
		for (const s of topSites) {
			const key = s.brand || s.host;
			const existing = map.get(key);
			if (existing) {
				existing.hits += s.hits;
				existing.upload_bytes += s.upload_bytes;
				existing.download_bytes += s.download_bytes;
				existing.total_bytes += s.total_bytes;
				if (s.last_seen_at > existing.last_seen_at)
					existing.last_seen_at = s.last_seen_at;
				existing.subdomains.push(s);
			} else {
				map.set(key, {
					brand: key,
					category: s.category,
					hits: s.hits,
					upload_bytes: s.upload_bytes,
					download_bytes: s.download_bytes,
					total_bytes: s.total_bytes,
					last_seen_at: s.last_seen_at,
					subdomains: [s],
				});
			}
		}
		return Array.from(map.values()).sort((a, b) =>
			siteSort === "hits"
				? b.hits - a.hits || b.total_bytes - a.total_bytes
				: b.total_bytes - a.total_bytes || b.hits - a.hits,
		);
	}, [topSites, siteSort]);

	const filteredBrands = useMemo(() => {
		let list = brandGroups;
		if (catFilter) list = list.filter((g) => g.category === catFilter);
		if (siteSearch) {
			const q = siteSearch.toLowerCase();
			list = list.filter(
				(g) =>
					g.brand.toLowerCase().includes(q) ||
					g.subdomains.some((s) => s.host.toLowerCase().includes(q)),
			);
		}
		return list;
	}, [brandGroups, catFilter, siteSearch]);

	const filteredFlat = useMemo(() => {
		let list = [...topSites].sort((a, b) =>
			siteSort === "hits"
				? b.hits - a.hits || b.total_bytes - a.total_bytes
				: b.total_bytes - a.total_bytes || b.hits - a.hits,
		);
		if (catFilter) list = list.filter((s) => s.category === catFilter);
		if (siteSearch) {
			const q = siteSearch.toLowerCase();
			list = list.filter(
				(s) =>
					s.host.toLowerCase().includes(q) ||
					(s.brand && s.brand.toLowerCase().includes(q)),
			);
		}
		return list;
	}, [topSites, siteSort, catFilter, siteSearch]);

	const toggleExpand = (brand: string) => {
		const next = new Set(expandedBrands);
		if (next.has(brand)) next.delete(brand);
		else next.add(brand);
		setExpandedBrands(next);
	};

	return (
		<Section title="历史访问网站排行">
			<div className="space-y-3">
				{/* Toolbar */}
				<div className="flex flex-wrap items-center gap-2">
					<Tabs
						value={siteMode}
						onValueChange={(v) => setSiteMode(v as "brand" | "flat")}
						variant="segment"
					>
						<TabsList aria-label="聚合模式" wrapperClassName="w-auto">
							<TabsTrigger value="brand" className="px-2.5 py-1 text-xs">
								按品牌聚合
							</TabsTrigger>
							<TabsTrigger value="flat" className="px-2.5 py-1 text-xs">
								原始域名明细
							</TabsTrigger>
						</TabsList>
					</Tabs>
					<Tabs
						value={siteSort}
						onValueChange={(v) => setSiteSort(v as "bytes" | "hits")}
						variant="segment"
					>
						<TabsList aria-label="排序方式" wrapperClassName="w-auto">
							<TabsTrigger value="bytes" className="px-2.5 py-1 text-xs">
								按流量
							</TabsTrigger>
							<TabsTrigger value="hits" className="px-2.5 py-1 text-xs">
								按次数
							</TabsTrigger>
						</TabsList>
					</Tabs>
					<div className="flex flex-wrap items-center gap-1">
						<Button
							variant={catFilter === "" ? "default" : "outline"}
							size="sm"
							onClick={() => setCatFilter("")}
							className="text-xs"
						>
							全部
						</Button>
						{topCats.map((c) => (
							<Button
								key={c}
								variant={catFilter === c ? "default" : "outline"}
								size="sm"
								onClick={() => setCatFilter(catFilter === c ? "" : c)}
								className="text-xs"
							>
								{c}
							</Button>
						))}
					</div>
					<SearchInput
						label="搜索网站"
						placeholder="搜索网站"
						value={siteSearch}
						onChange={(v) => setSiteSearch(v)}
						onClear={() => setSiteSearch("")}
						className="ml-auto w-44"
					/>
				</div>

				{/* Content */}
				{siteMode === "brand" ? (
					filteredBrands.length === 0 ? (
						<p className="py-4 text-center text-muted-foreground text-xs">
							无匹配数据
						</p>
					) : (
						<div className="divide-y divide-border rounded-lg border border-border">
							{filteredBrands.map((g) => {
								const expanded = expandedBrands.has(g.brand);
								const hasMulti = g.subdomains.length > 1;
								return (
									<div key={g.brand}>
										<button
											type="button"
											className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted/30"
											onClick={() => hasMulti && toggleExpand(g.brand)}
										>
											{hasMulti ? (
												expanded ? (
													<ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
												) : (
													<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
												)
											) : (
												<span className="size-3.5 shrink-0" />
											)}
											<span className="min-w-0 flex-1 truncate font-medium">
												{g.brand}
											</span>
											{g.category && (
												<Badge
													tone={catTone(g.category)}
													className="shrink-0 text-[10px]"
												>
													{g.category}
												</Badge>
											)}
											<span className="w-14 text-right text-muted-foreground tabular-nums">
												{g.hits} 次
											</span>
											<span className="w-16 text-right tabular-nums">
												{bytesOrDash(g.total_bytes)}
											</span>
											<span className="w-24 text-right text-muted-foreground tabular-nums">
												{fmtDateTime(g.last_seen_at)}
											</span>
										</button>
										{expanded &&
											g.subdomains.map((s) => (
												<div
													key={s.host}
													className="flex items-center gap-2 bg-muted/10 py-1.5 pr-3 pl-10 text-[11px]"
												>
													<span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
														{s.host}
													</span>
													<span className="w-14 text-right text-muted-foreground tabular-nums">
														{s.hits} 次
													</span>
													<span className="w-16 text-right text-muted-foreground tabular-nums">
														{bytesOrDash(s.total_bytes)}
													</span>
													<span className="w-24 text-right text-muted-foreground tabular-nums">
														{fmtDateTime(s.last_seen_at)}
													</span>
												</div>
											))}
									</div>
								);
							})}
						</div>
					)
				) : filteredFlat.length === 0 ? (
					<p className="py-4 text-center text-muted-foreground text-xs">
						无匹配数据
					</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-xs">
							<thead>
								<tr className="border-border border-b text-left text-muted-foreground">
									<th className="px-2 py-1.5 font-medium">域名</th>
									<th className="px-2 py-1.5 font-medium">品牌</th>
									<th className="px-2 py-1.5 font-medium">分类</th>
									<th className="px-2 py-1.5 text-right font-medium">次数</th>
									<th className="px-2 py-1.5 text-right font-medium">下载</th>
									<th className="px-2 py-1.5 text-right font-medium">上传</th>
									<th className="px-2 py-1.5 text-right font-medium">总流量</th>
									<th className="px-2 py-1.5 text-right font-medium">
										最后访问
									</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-border">
								{filteredFlat.map((s) => (
									<tr key={s.host} className="hover:bg-muted/20">
										<td className="max-w-[200px] truncate px-2 py-1.5 font-mono">
											{s.host}
										</td>
										<td className="px-2 py-1.5">{s.brand || "—"}</td>
										<td className="px-2 py-1.5">
											{s.category ? (
												<Badge
													tone={catTone(s.category)}
													className="text-[10px]"
												>
													{s.category}
												</Badge>
											) : (
												"—"
											)}
										</td>
										<td className="px-2 py-1.5 text-right tabular-nums">
											{s.hits}
										</td>
										<td className="px-2 py-1.5 text-right tabular-nums">
											{bytesOrDash(s.download_bytes)}
										</td>
										<td className="px-2 py-1.5 text-right text-muted-foreground tabular-nums">
											{bytesOrDash(s.upload_bytes)}
										</td>
										<td className="px-2 py-1.5 text-right font-medium tabular-nums">
											{bytesOrDash(s.total_bytes)}
										</td>
										<td className="px-2 py-1.5 text-right text-muted-foreground tabular-nums">
											{fmtDateTime(s.last_seen_at)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</div>
		</Section>
	);
}
