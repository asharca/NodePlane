import {
	ArrowDownWideNarrow,
	ChevronDown,
	ChevronRight,
	Clock,
	Globe,
	LayoutDashboard,
	Monitor,
	Network,
	Pencil,
	PieChart,
	Radio,
	Search,
	User,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { SearchInput, StatusBadge } from "@/components/layout-primitives";
import { RequestError } from "@/components/request-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusDot } from "@/components/ui/status-dot";
import type { gateway } from "@/lib/client.gen";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useTrafficActorDetail, useTrafficActors } from "@/queries";

// ---------------------------------------------------------------------------
// Helpers & tokens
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

function bytesOrDash(b: number): string {
	return b > 0 ? formatBytes(b) : "—";
}

const RANGE_LABELS: Record<string, string> = {
	"1h": "近 1 小时",
	"6h": "近 6 小时",
	"24h": "近 24 小时",
	"7d": "近 7 天",
	"14d": "近 14 天",
	"30d": "近 30 天",
	"90d": "近 90 天",
	"180d": "近 180 天",
	"365d": "近 1 年",
	all: "全部历史",
};

function formatRangeLabel(range: string): string {
	if (RANGE_LABELS[range]) return RANGE_LABELS[range];
	if (range.startsWith("custom:")) {
		const [fromRaw, toRaw] = range.slice("custom:".length).split("..");
		if (fromRaw && toRaw) {
			return `${fmtDateTime(fromRaw)} ~ ${fmtDateTime(toRaw)}`;
		}
	}
	return range;
}
interface CategoryStyle {
	bar: string;
	dot: string;
	tag: string;
}

const DEFAULT_CATEGORY_STYLE: CategoryStyle = {
	bar: "bg-muted-foreground/45",
	dot: "bg-muted-foreground/60",
	tag: "border-border bg-muted/60 text-muted-foreground",
};

const CATEGORY_STYLE: Record<string, CategoryStyle> = {
	AI: {
		bar: "bg-blue-500",
		dot: "bg-blue-500",
		tag: "border-blue-500/25 bg-blue-500/10 text-blue-600 dark:text-blue-400",
	},
	开发: {
		bar: "bg-violet-500",
		dot: "bg-violet-500",
		tag: "border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-400",
	},
	办公: {
		bar: "bg-cyan-500",
		dot: "bg-cyan-500",
		tag: "border-cyan-500/25 bg-cyan-500/10 text-cyan-700 dark:text-cyan-400",
	},
	影音: {
		bar: "bg-amber-500",
		dot: "bg-amber-500",
		tag: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400",
	},
	社交: {
		bar: "bg-rose-500",
		dot: "bg-rose-500",
		tag: "border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400",
	},
	搜索: {
		bar: "bg-emerald-500",
		dot: "bg-emerald-500",
		tag: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
	},
	购物: {
		bar: "bg-orange-500",
		dot: "bg-orange-500",
		tag: "border-orange-500/25 bg-orange-500/10 text-orange-700 dark:text-orange-400",
	},
	金融: {
		bar: "bg-yellow-500",
		dot: "bg-yellow-500",
		tag: "border-yellow-500/30 bg-yellow-500/10 text-yellow-700 dark:text-yellow-400",
	},
	基础设施: {
		bar: "bg-muted-foreground/50",
		dot: "bg-muted-foreground/50",
		tag: "border-border bg-muted/70 text-muted-foreground",
	},
	国内直连: {
		bar: "bg-teal-500",
		dot: "bg-teal-500",
		tag: "border-teal-500/25 bg-teal-500/10 text-teal-700 dark:text-teal-400",
	},
};

function catStyle(category: string): CategoryStyle {
	return CATEGORY_STYLE[category] ?? DEFAULT_CATEGORY_STYLE;
}

function CategoryTag({
	category,
	className,
}: {
	category: string;
	className?: string;
}) {
	const style = catStyle(category);
	return (
		<span
			className={cn(
				"inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 font-medium text-[10px] leading-tight",
				style.tag,
				className,
			)}
		>
			<span
				aria-hidden="true"
				className={cn("size-1.5 rounded-full", style.dot)}
			/>
			{category}
		</span>
	);
}

type SiteRoute = "domestic" | "overseas" | "mixed";

function inferSiteRoute(s: gateway.SiteVisitSummary): SiteRoute {
	if (s.route === "domestic" || s.route === "overseas" || s.route === "mixed") {
		return s.route;
	}
	const dom = s.domestic_bytes ?? 0;
	const over = s.overseas_bytes ?? 0;
	if (dom > 0 && over > 0) return "mixed";
	if (dom > 0) return "domestic";
	if (over > 0) return "overseas";
	if (s.category === "国内直连") return "domestic";
	return "overseas";
}

function mergeGroupRoute(a: SiteRoute, b: SiteRoute): SiteRoute {
	if (a === b) return a;
	return "mixed";
}

function RouteBadge({ route }: { route: SiteRoute }) {
	if (route === "domestic") {
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-teal-500/30 bg-teal-500/10 px-1.5 py-0.5 font-medium text-[10px] text-teal-700 leading-tight dark:text-teal-400">
				<span
					aria-hidden="true"
					className="size-1.5 rounded-full bg-teal-500"
				/>
				国内 · ROS
			</span>
		);
	}
	if (route === "mixed") {
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-medium text-[10px] text-amber-700 leading-tight dark:text-amber-400">
				<span
					aria-hidden="true"
					className="size-1.5 rounded-full bg-amber-500"
				/>
				混合路线
			</span>
		);
	}
	return (
		<span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 font-medium text-[10px] text-indigo-700 leading-tight dark:text-indigo-400">
			<span
				aria-hidden="true"
				className="size-1.5 rounded-full bg-indigo-500"
			/>
			国外 · Mihomo
		</span>
	);
}

function SegmentedToggle<T extends string>({
	value,
	onChange,
	options,
	ariaLabel,
	fullWidth = false,
}: {
	value: T;
	onChange: (value: T) => void;
	options: ReadonlyArray<{ value: T; label: string }>;
	ariaLabel: string;
	fullWidth?: boolean;
}) {
	return (
		<fieldset
			aria-label={ariaLabel}
			className={cn(
				"inline-flex items-center gap-0.5 rounded-lg border border-border/70 bg-muted/70 p-0.5",
				fullWidth && "flex w-full",
			)}
		>
			{options.map((opt) => {
				const active = value === opt.value;
				return (
					<button
						key={opt.value}
						type="button"
						aria-pressed={active}
						onClick={() => onChange(opt.value)}
						className={cn(
							"rounded-md px-2.5 py-1 font-medium text-xs transition-colors",
							fullWidth && "flex-1 text-center",
							active
								? "bg-background text-foreground shadow-xs"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						{opt.label}
					</button>
				);
			})}
		</fieldset>
	);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ActorAnalyticsPanelProps {
	range: string;
	selectedActor: { kind: string; key: string } | null;
	onSelectActor: (actor: { kind: string; key: string } | null) => void;
	onEditDeviceAlias?: (ip: string, site?: string) => void;
	className?: string;
}

interface BrandGroup {
	brand: string;
	category: string;
	route: SiteRoute;
	hits: number;
	upload_bytes: number;
	download_bytes: number;
	total_bytes: number;
	domestic_bytes: number;
	overseas_bytes: number;
	last_seen_at: string;
	subdomains: gateway.SiteVisitSummary[];
}

type DetailTab = "overview" | "sites" | "live" | "ip";
type RouteFilter = "all" | "domestic" | "overseas";

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const EMPTY_ACTORS: gateway.ActorSummary[] = [];
const INITIAL_SITES_LIMIT = 30;

export function ActorAnalyticsPanel({
	range,
	selectedActor,
	onSelectActor,
	onEditDeviceAlias,
	className,
}: ActorAnalyticsPanelProps) {
	const [listSearch, setListSearch] = useState("");
	const [listKind, setListKind] = useState("");
	const [onlyOnline, setOnlyOnline] = useState(false);
	const [siteFilter, setSiteFilter] = useState<"" | "贵阳" | "遵义">("");
	const [actorRouteFilter, setActorRouteFilter] = useState<RouteFilter>("all");

	const actorsQuery = useTrafficActors({
		Range: range,
		Kind: listKind,
		Search: listSearch,
	});

	const actors = Array.isArray(actorsQuery.data?.actors)
		? actorsQuery.data.actors
		: EMPTY_ACTORS;

	const onlineCount = useMemo(
		() => actors.filter((a) => a.online).length,
		[actors],
	);

	const visibleActors = useMemo(() => {
		return actors.filter((a) => {
			if (onlyOnline && !a.online) return false;
			if (siteFilter && a.site !== siteFilter) return false;
			if (actorRouteFilter === "domestic" && (a.domestic_bytes ?? 0) <= 0) {
				return false;
			}
			if (actorRouteFilter === "overseas" && (a.overseas_bytes ?? 0) <= 0) {
				return false;
			}
			return true;
		});
	}, [actors, onlyOnline, siteFilter, actorRouteFilter]);

	const useBytesScale = useMemo(
		() => visibleActors.some((a) => a.range_bytes > 0),
		[visibleActors],
	);

	const maxActorMetric = useMemo(() => {
		let max = 0;
		for (const a of visibleActors) {
			const val = useBytesScale ? a.range_bytes : a.range_hits;
			if (val > max) max = val;
		}
		return max;
	}, [visibleActors, useBytesScale]);

	// Auto-select first actor
	useEffect(() => {
		if (!selectedActor && actors.length > 0) {
			onSelectActor({ kind: actors[0].kind, key: actors[0].key });
		}
	}, [selectedActor, actors, onSelectActor]);

	const hasFilters = Boolean(
		listSearch.trim() ||
			listKind ||
			onlyOnline ||
			siteFilter ||
			actorRouteFilter !== "all",
	);

	const resetListFilters = () => {
		setListSearch("");
		setListKind("");
		setOnlyOnline(false);
		setSiteFilter("");
		setActorRouteFilter("all");
	};

	return (
		<section
			aria-label="按人分析 · 用户与设备访问画像"
			className={cn(
				"flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-background lg:flex-row",
				className,
			)}
		>
			{/* Left column – pinned directory rail with independent scroll */}
			<aside className="flex min-h-0 w-full shrink-0 flex-col border-border/80 border-b bg-muted/15 lg:w-[304px] lg:border-r lg:border-b-0 xl:w-[324px]">
				<div className="shrink-0 space-y-2 border-border/70 border-b p-3">
					<div className="flex items-center justify-between gap-2">
						<span className="font-semibold text-xs">用户与设备目录</span>
						<span className="text-[11px] text-muted-foreground tabular-nums">
							{formatRangeLabel(range)} · 共 {actors.length}
						</span>
					</div>

					<SearchInput
						label="搜索人员或设备"
						placeholder="搜索姓名、账号或 IP..."
						value={listSearch}
						onChange={(v) => setListSearch(v)}
						onClear={() => setListSearch("")}
						className="h-8 max-w-none text-xs"
					/>

					<SegmentedToggle
						ariaLabel="类型筛选"
						value={listKind || "all"}
						onChange={(v) => setListKind(v === "all" ? "" : v)}
						fullWidth
						options={[
							{ value: "all", label: "全部" },
							{ value: "proxy_account", label: "远程用户" },
							{ value: "lan_device", label: "内网设备" },
						]}
					/>

					{/* Compact filter pills: online + site + route */}
					<div className="flex flex-wrap items-center gap-1">
						<button
							type="button"
							aria-pressed={onlyOnline}
							onClick={() => setOnlyOnline((v) => !v)}
							className={cn(
								"inline-flex h-6 items-center gap-1 rounded-md border px-2 font-medium text-[11px] transition-colors",
								onlyOnline
									? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
									: "border-border bg-background text-muted-foreground hover:text-foreground",
							)}
						>
							<StatusDot tone="success" pulse={onlineCount > 0} />
							<span>
								{onlyOnline
									? `仅看在线 (${onlineCount})`
									: `在线 ${onlineCount}`}
							</span>
						</button>

						{(["贵阳", "遵义"] as const).map((s) => {
							const active = siteFilter === s;
							return (
								<button
									key={s}
									type="button"
									aria-pressed={active}
									onClick={() => setSiteFilter(active ? "" : s)}
									className={cn(
										"inline-flex h-6 items-center rounded-md border px-2 font-medium text-[11px] transition-colors",
										active
											? "border-primary/40 bg-primary/10 text-primary"
											: "border-border bg-background text-muted-foreground hover:text-foreground",
									)}
								>
									{s}
								</button>
							);
						})}

						<button
							type="button"
							aria-pressed={actorRouteFilter === "domestic"}
							onClick={() =>
								setActorRouteFilter((prev) =>
									prev === "domestic" ? "all" : "domestic",
								)
							}
							className={cn(
								"inline-flex h-6 items-center gap-1 rounded-md border px-2 font-medium text-[11px] transition-colors",
								actorRouteFilter === "domestic"
									? "border-teal-500/40 bg-teal-500/10 text-teal-700 dark:text-teal-400"
									: "border-border bg-background text-muted-foreground hover:text-foreground",
							)}
						>
							<span
								aria-hidden="true"
								className="size-1.5 rounded-full bg-teal-500"
							/>
							国内
						</button>

						<button
							type="button"
							aria-pressed={actorRouteFilter === "overseas"}
							onClick={() =>
								setActorRouteFilter((prev) =>
									prev === "overseas" ? "all" : "overseas",
								)
							}
							className={cn(
								"inline-flex h-6 items-center gap-1 rounded-md border px-2 font-medium text-[11px] transition-colors",
								actorRouteFilter === "overseas"
									? "border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-400"
									: "border-border bg-background text-muted-foreground hover:text-foreground",
							)}
						>
							<span
								aria-hidden="true"
								className="size-1.5 rounded-full bg-indigo-500"
							/>
							国外
						</button>
					</div>
				</div>

				<div className="max-h-[260px] min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2 lg:max-h-none">
					{actorsQuery.isLoading ? (
						[0, 1, 2, 3, 4].map((key) => (
							<div
								key={key}
								className="space-y-2 rounded-xl border border-border/50 bg-background/60 p-3"
							>
								<div className="flex items-center justify-between gap-2">
									<Skeleton className="h-4 w-28" />
									<Skeleton className="h-3.5 w-14" />
								</div>
								<Skeleton className="h-3 w-36" />
								<Skeleton className="h-2.5 w-full rounded-full" />
							</div>
						))
					) : actorsQuery.isError ? (
						<RequestError
							compact
							title="人员与设备列表加载失败"
							onRetry={() => void actorsQuery.refetch()}
							retrying={actorsQuery.isFetching}
						/>
					) : visibleActors.length === 0 ? (
						<EmptyState
							className="m-0 px-3 py-8"
							title={
								hasFilters ? "没有匹配的人员或设备" : "当前范围无人员或设备数据"
							}
							action={
								hasFilters ? (
									<Button
										size="sm"
										variant="outline"
										onClick={resetListFilters}
									>
										重置筛选
									</Button>
								) : undefined
							}
						/>
					) : (
						visibleActors.map((a) => {
							const isSelected =
								selectedActor?.kind === a.kind && selectedActor?.key === a.key;
							const primaryTitle = a.display_name || a.key;
							const showKeySub =
								Boolean(a.display_name) && a.display_name !== a.key;
							const actorMetric = useBytesScale ? a.range_bytes : a.range_hits;
							const barPct =
								maxActorMetric > 0 && actorMetric > 0
									? Math.max(
											6,
											Math.round((actorMetric / maxActorMetric) * 100),
										)
									: 0;
							const domB = a.domestic_bytes ?? 0;
							const overB = a.overseas_bytes ?? 0;
							const splitTotal = domB + overB;
							const domShare =
								splitTotal > 0 ? Math.round((domB / splitTotal) * 100) : 0;
							const overShare = splitTotal > 0 ? 100 - domShare : 0;
							const topCats = Array.isArray(a.top_categories)
								? a.top_categories
								: [];

							return (
								<button
									key={`${a.kind}:${a.key}`}
									type="button"
									aria-pressed={isSelected}
									className={cn(
										"relative w-full rounded-xl border py-2 pr-3 pl-3.5 text-left transition-colors",
										isSelected
											? "border-primary/40 bg-background shadow-xs ring-1 ring-primary/15"
											: "border-transparent hover:border-border/80 hover:bg-background/75",
									)}
									onClick={() => onSelectActor({ kind: a.kind, key: a.key })}
								>
									{isSelected && (
										<span
											aria-hidden="true"
											className="absolute inset-y-2.5 left-1 w-[3px] rounded-full bg-primary"
										/>
									)}

									{/* Row 1: dot + name + metric */}
									<div className="flex items-center gap-2">
										<StatusDot
											tone={a.online ? "success" : "neutral"}
											pulse={a.online}
										/>
										<span className="min-w-0 flex-1 truncate font-semibold text-[13px]">
											{primaryTitle}
										</span>
										<span className="shrink-0 font-medium text-xs tabular-nums">
											{a.range_bytes > 0
												? formatBytes(a.range_bytes)
												: `${a.range_hits} 次`}
										</span>
									</div>

									{/* Row 2: identifier + site */}
									<div className="mt-1 flex items-center justify-between gap-2 pl-4">
										<span
											className={cn(
												"min-w-0 truncate text-[11px] text-muted-foreground",
												showKeySub && "font-mono",
											)}
										>
											{showKeySub
												? a.key
												: a.kind === "proxy_account"
													? "远程用户"
													: "内网设备"}
										</span>
										<span className="inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
											{a.kind === "proxy_account" ? (
												<User className="size-2.5" aria-hidden="true" />
											) : (
												<Monitor className="size-2.5" aria-hidden="true" />
											)}
											{a.site || (a.kind === "proxy_account" ? "远程" : "内网")}
										</span>
									</div>

									{/* Row 3: domestic/overseas mini breakdown or categories */}
									{(splitTotal > 0 || topCats.length > 0) && (
										<div className="mt-1.5 flex items-center justify-between gap-1.5 pl-4 text-[10px]">
											<div className="flex min-w-0 items-center gap-1 overflow-hidden">
												{topCats.slice(0, 2).map((c) => (
													<CategoryTag key={c} category={c} />
												))}
											</div>
											{splitTotal > 0 && (
												<span className="shrink-0 text-muted-foreground tabular-nums">
													{domB > 0 && (
														<span className="text-teal-600 dark:text-teal-400">
															内 {formatBytes(domB)}
														</span>
													)}
													{domB > 0 && overB > 0 && " · "}
													{overB > 0 && (
														<span className="text-indigo-600 dark:text-indigo-400">
															外 {formatBytes(overB)}
														</span>
													)}
												</span>
											)}
										</div>
									)}

									{/* Live host strip */}
									{a.current_host && (
										<p className="mt-1.5 ml-4 flex items-center gap-1.5 truncate rounded-md bg-primary/[0.07] px-2 py-0.5 text-[11px] text-primary">
											<Radio className="size-3 shrink-0" aria-hidden="true" />
											<span className="truncate">
												正在访问 {a.current_brand || a.current_host}
											</span>
										</p>
									)}

									{/* Bi-color domestic/overseas activity bar */}
									{barPct > 0 && (
										<div
											aria-hidden="true"
											className="mt-1.5 ml-4 flex h-[3px] overflow-hidden rounded-full bg-muted/80"
										>
											{splitTotal > 0 ? (
												<div
													className="flex h-full overflow-hidden rounded-full"
													style={{ width: `${barPct}%` }}
												>
													{domShare > 0 && (
														<div
															className="h-full bg-teal-500"
															style={{ width: `${domShare}%` }}
														/>
													)}
													{overShare > 0 && (
														<div
															className="h-full bg-indigo-500"
															style={{ width: `${overShare}%` }}
														/>
													)}
												</div>
											) : (
												<div
													className={cn(
														"h-full rounded-full transition-all",
														isSelected ? "bg-primary" : "bg-primary/40",
													)}
													style={{ width: `${barPct}%` }}
												/>
											)}
										</div>
									)}
								</button>
							);
						})
					)}
				</div>

				<div className="flex shrink-0 items-center justify-between border-border/70 border-t bg-card/60 px-3 py-2 text-[11px] text-muted-foreground">
					<div className="flex items-center gap-2">
						<span className="tabular-nums">
							显示 {visibleActors.length} / {actors.length}
						</span>
						{hasFilters && (
							<button
								type="button"
								onClick={resetListFilters}
								className="text-primary hover:underline"
							>
								显示全部
							</button>
						)}
					</div>
					<span className="tabular-nums">在线 {onlineCount}</span>
				</div>
			</aside>

			{/* Right column – pinned header + tabbed detail workspace */}
			<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
				<ActorDetail
					kind={selectedActor?.kind ?? ""}
					actorKey={selectedActor?.key ?? ""}
					range={range}
					enabled={selectedActor !== null}
					onEditDeviceAlias={onEditDeviceAlias}
				/>
			</div>
		</section>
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

	const [detailTab, setDetailTab] = useState<DetailTab>("overview");
	const [siteMode, setSiteMode] = useState<"brand" | "flat">("brand");
	const [siteSort, setSiteSort] = useState<
		"bytes" | "domestic" | "overseas" | "hits"
	>("bytes");
	const [siteRouteFilter, setSiteRouteFilter] = useState<RouteFilter>("all");
	const [siteSearch, setSiteSearch] = useState("");
	const [catFilter, setCatFilter] = useState("");
	const [expandedBrands, setExpandedBrands] = useState<Set<string>>(new Set());

	// Reset local state when actor changes
	useEffect(() => {
		void kind;
		void actorKey;
		setDetailTab("overview");
		setSiteSearch("");
		setCatFilter("");
		setSiteRouteFilter("all");
		setExpandedBrands(new Set());
	}, [kind, actorKey]);

	const hasAnyBytes = (detail?.top_sites ?? []).some((s) => s.total_bytes > 0);
	useEffect(() => {
		void kind;
		void actorKey;
		setSiteSort(hasAnyBytes ? "bytes" : "hits");
	}, [kind, actorKey, hasAnyBytes]);

	if (!enabled) {
		return (
			<div className="flex flex-1 items-center justify-center p-6">
				<EmptyState
					title="请在左侧选择人员或设备"
					description="选择任意人员或内网设备后，将在此展示国内直连与国外代理流量分布、类别偏好、24 小时活跃分布与历史域名排行。"
					icon={<Search className="size-5" />}
				/>
			</div>
		);
	}

	if (isError && !detail) {
		return (
			<div className="p-5">
				<RequestError
					compact
					title="访问画像加载失败"
					onRetry={() => void refetch()}
					retrying={isFetching}
				/>
			</div>
		);
	}

	if (isLoading || !detail) {
		return (
			<div className="space-y-4 p-5">
				<div className="overflow-hidden rounded-xl border border-border bg-background">
					<div className="flex items-start justify-between gap-3 p-4">
						<div className="flex items-center gap-3">
							<Skeleton className="size-10 rounded-xl" />
							<div className="space-y-2">
								<Skeleton className="h-5 w-40" />
								<Skeleton className="h-3.5 w-52" />
							</div>
						</div>
						<Skeleton className="h-8 w-20 rounded-full" />
					</div>
					<div className="grid grid-cols-2 gap-px border-border/70 border-t bg-border/60 sm:grid-cols-4">
						{[0, 1, 2, 3].map((k) => (
							<div key={k} className="space-y-1.5 bg-card/40 px-4 py-3">
								<Skeleton className="h-3 w-14" />
								<Skeleton className="h-5 w-20" />
							</div>
						))}
					</div>
				</div>
				<div className="grid gap-4 xl:grid-cols-2">
					<Skeleton className="h-56 w-full rounded-xl" />
					<Skeleton className="h-56 w-full rounded-xl" />
				</div>
				<Skeleton className="h-44 w-full rounded-xl" />
			</div>
		);
	}

	const actor = detail.actor;
	const liveSessions = Array.isArray(detail.live_sessions)
		? detail.live_sessions
		: [];
	const categories = Array.isArray(detail.categories) ? detail.categories : [];
	const heatmap = Array.isArray(detail.hourly_heatmap)
		? detail.hourly_heatmap
		: [];
	const topSites = Array.isArray(detail.top_sites) ? detail.top_sites : [];
	const ipTrail = Array.isArray(detail.ip_trail) ? detail.ip_trail : [];

	const domBytes = actor.domestic_bytes ?? 0;
	const overBytes = actor.overseas_bytes ?? 0;
	const routeKnownTotal = domBytes + overBytes;
	const domPct =
		routeKnownTotal > 0 ? Math.round((domBytes / routeKnownTotal) * 100) : 0;
	const overPct = routeKnownTotal > 0 ? 100 - domPct : 0;
	const topCategory = categories[0];

	const detailTabs: Array<{
		id: DetailTab;
		label: string;
		count?: number;
		icon: ReactNode;
	}> = [
		{
			id: "overview",
			label: "画像概览",
			icon: <LayoutDashboard className="size-3.5" aria-hidden="true" />,
		},
		{
			id: "sites",
			label: "访问域名",
			count: topSites.length,
			icon: <ArrowDownWideNarrow className="size-3.5" aria-hidden="true" />,
		},
		{
			id: "live",
			label: "实时连接",
			count: liveSessions.length,
			icon: <Radio className="size-3.5" aria-hidden="true" />,
		},
		{
			id: "ip",
			label: "IP 轨迹",
			count: ipTrail.length,
			icon: <Network className="size-3.5" aria-hidden="true" />,
		},
	];

	return (
		<>
			{/* Pinned compact hero header + sub-tabs */}
			<div className="shrink-0 border-border/80 border-b bg-background">
				<div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
					<div className="flex min-w-0 items-center gap-3">
						<div className="relative flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/60 text-foreground">
							{kind === "proxy_account" ? (
								<User className="size-4" aria-hidden="true" />
							) : (
								<Monitor className="size-4" aria-hidden="true" />
							)}
							<span
								aria-hidden="true"
								className={cn(
									"absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background",
									actor.online ? "bg-success" : "bg-muted-foreground/45",
								)}
							/>
						</div>
						<div className="min-w-0">
							<div className="flex flex-wrap items-center gap-2">
								<h3 className="truncate font-bold text-base">
									{actor.display_name || actor.key}
								</h3>
								<StatusBadge
									dot={actor.online}
									tone={actor.online ? "success" : "neutral"}
									label={
										actor.online
											? actor.online_count > 1
												? `在线 (${actor.online_count})`
												: "在线"
											: "离线"
									}
								/>
								{actor.site && (
									<span className="inline-flex items-center rounded-md border border-border bg-muted/60 px-1.5 py-0.5 font-medium text-[11px] text-muted-foreground">
										{actor.site}
									</span>
								)}
							</div>
							<div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
								<span className="inline-flex items-center gap-1 font-mono">
									{actor.key}
									<CopyButton
										text={actor.key}
										className="size-5 rounded text-muted-foreground hover:text-foreground"
									/>
								</span>
								<span aria-hidden="true">·</span>
								<span>
									{kind === "proxy_account" ? "远程代理账号" : "内网设备"}
								</span>
								<span aria-hidden="true">·</span>
								<span className="tabular-nums">
									最后活跃 {fmtDateTime(actor.last_active_at)}
								</span>
							</div>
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

				{/* Compact 4-KPI Strip */}
				<div className="grid grid-cols-2 divide-y divide-border/70 border-border/70 border-t bg-card/35 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
					<div className="px-4 py-2.5">
						<div className="flex items-center justify-between text-[11px] text-muted-foreground">
							<span>区间总流量</span>
							<span className="tabular-nums">{formatRangeLabel(range)}</span>
						</div>
						<p className="mt-0.5 font-semibold text-sm tabular-nums sm:text-base">
							{actor.range_bytes > 0 ? formatBytes(actor.range_bytes) : "—"}
						</p>
						{routeKnownTotal > 0 ? (
							<div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-muted/80">
								{domPct > 0 && (
									<div
										className="h-full bg-teal-500"
										style={{ width: `${domPct}%` }}
									/>
								)}
								{overPct > 0 && (
									<div
										className="h-full bg-indigo-500"
										style={{ width: `${overPct}%` }}
									/>
								)}
							</div>
						) : (
							<p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
								{(actor.range_hits ?? 0).toLocaleString()} 次解析
							</p>
						)}
					</div>

					<div className="px-4 py-2.5">
						<div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
							<span
								aria-hidden="true"
								className="size-1.5 rounded-full bg-teal-500"
							/>
							<span>国内流量 · ROS</span>
						</div>
						<p className="mt-0.5 font-semibold text-sm tabular-nums sm:text-base">
							{domBytes > 0 ? formatBytes(domBytes) : "—"}
						</p>
						<p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
							{routeKnownTotal > 0 ? `占比 ${domPct}%` : "路由器直连统计"}
						</p>
					</div>

					<div className="px-4 py-2.5">
						<div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
							<span
								aria-hidden="true"
								className="size-1.5 rounded-full bg-indigo-500"
							/>
							<span>国外流量 · Mihomo</span>
						</div>
						<p className="mt-0.5 font-semibold text-sm tabular-nums sm:text-base">
							{overBytes > 0 ? formatBytes(overBytes) : "—"}
						</p>
						<p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
							{routeKnownTotal > 0 ? `占比 ${overPct}%` : "代理隧道统计"}
						</p>
					</div>

					<div className="px-4 py-2.5">
						<p className="text-[11px] text-muted-foreground">偏好与活跃</p>
						<p className="mt-0.5 flex items-center gap-1.5 font-semibold text-sm sm:text-base">
							{topCategory && (
								<span
									aria-hidden="true"
									className={cn(
										"size-2 shrink-0 rounded-full",
										catStyle(topCategory.category).dot,
									)}
								/>
							)}
							<span className="truncate">
								{topCategory ? topCategory.category : "—"}
							</span>
						</p>
						<p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
							{liveSessions.length > 0
								? `${liveSessions.length} 实时连接 · ${topSites.length} 域名`
								: `${(actor.range_hits ?? 0).toLocaleString()} 次 · ${topSites.length} 域名`}
						</p>
					</div>
				</div>

				{/* Detail workspace sub-tabs */}
				<div
					role="tablist"
					aria-label="访问画像子视图"
					className="flex flex-wrap items-center gap-1 border-border/70 border-t bg-muted/20 px-4 py-1.5 sm:px-5"
				>
					{detailTabs.map((t) => {
						const active = detailTab === t.id;
						return (
							<button
								key={t.id}
								type="button"
								role="tab"
								aria-selected={active}
								onClick={() => setDetailTab(t.id)}
								className={cn(
									"inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium text-xs transition-colors",
									active
										? "bg-background text-foreground shadow-xs ring-1 ring-border/80"
										: "text-muted-foreground hover:bg-background/50 hover:text-foreground",
								)}
							>
								{t.icon}
								<span>{t.label}</span>
								{typeof t.count === "number" && (
									<span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
										{t.count}
									</span>
								)}
							</button>
						);
					})}
				</div>
			</div>

			{/* Single clean scrolling detail workspace */}
			<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
				{detailTab === "overview" && (
					<div className="space-y-4">
						<div className="grid gap-4 xl:grid-cols-2">
							<Section
								title="访问类别占比"
								icon={<PieChart className="size-3.5 text-muted-foreground" />}
								action={
									categories.length > 0 ? (
										<span className="text-[11px] text-muted-foreground">
											点击类别查看对应域名
										</span>
									) : undefined
								}
							>
								{categories.length === 0 ? (
									<p className="py-6 text-center text-muted-foreground text-xs">
										暂无类别数据
									</p>
								) : (
									<div>
										<div
											aria-hidden="true"
											className="mb-3.5 flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted/70"
										>
											{categories.map((c) => {
												const pct = Math.max(0, c.pct ?? 0);
												if (pct <= 0) return null;
												return (
													<div
														key={c.category}
														title={`${c.category}: ${pct.toFixed(1)}%`}
														className={cn(
															"h-full transition-opacity first:rounded-l-full last:rounded-r-full",
															catStyle(c.category).bar,
														)}
														style={{ width: `${Math.max(2, pct)}%` }}
													/>
												);
											})}
										</div>

										<div className="space-y-1">
											{categories.map((c) => {
												const style = catStyle(c.category);
												const active = catFilter === c.category;
												return (
													<button
														key={c.category}
														type="button"
														aria-pressed={active}
														onClick={() => {
															setCatFilter(active ? "" : c.category);
															setDetailTab("sites");
														}}
														className={cn(
															"group w-full rounded-lg border px-2.5 py-1.5 text-left transition-all",
															active
																? "border-primary/35 bg-primary/[0.06]"
																: "border-transparent hover:bg-muted/50",
														)}
													>
														<div className="flex items-center justify-between gap-2 text-xs">
															<div className="flex min-w-0 items-center gap-2">
																<span
																	aria-hidden="true"
																	className={cn(
																		"size-2 shrink-0 rounded-full",
																		style.dot,
																	)}
																/>
																<span className="truncate font-medium">
																	{c.category}
																</span>
															</div>
															<div className="flex shrink-0 items-center gap-2.5 tabular-nums">
																<span className="text-muted-foreground text-xs">
																	{(c.pct ?? 0).toFixed(1)}%
																</span>
																<span className="w-16 text-right text-[11px] text-muted-foreground">
																	{c.bytes > 0
																		? formatBytes(c.bytes)
																		: `${c.hits} 次`}
																</span>
															</div>
														</div>
														<div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted/70">
															<div
																className={cn(
																	"h-full rounded-full transition-all",
																	style.bar,
																)}
																style={{ width: `${Math.max(3, c.pct ?? 0)}%` }}
															/>
														</div>
													</button>
												);
											})}
										</div>
									</div>
								)}
							</Section>

							<HeatmapSection heatmap={heatmap} />
						</div>

						{/* Compact Top Sites Preview */}
						<Section
							title="高频服务速览"
							icon={
								<ArrowDownWideNarrow className="size-3.5 text-muted-foreground" />
							}
							action={
								topSites.length > 0 ? (
									<button
										type="button"
										onClick={() => setDetailTab("sites")}
										className="font-medium text-primary text-xs hover:underline"
									>
										查看全部 {topSites.length} 个域名 →
									</button>
								) : undefined
							}
						>
							{topSites.length === 0 ? (
								<p className="py-4 text-center text-muted-foreground text-xs">
									暂无历史访问域名记录
								</p>
							) : (
								<div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
									{topSites.slice(0, 6).map((s) => {
										const route = inferSiteRoute(s);
										return (
											<div
												key={s.host}
												className="flex flex-col justify-between rounded-xl border border-border/80 bg-card/30 px-3 py-2.5"
											>
												<div className="flex items-start justify-between gap-2">
													<div className="min-w-0">
														<p
															className="truncate font-medium text-xs"
															title={s.brand || s.host}
														>
															{s.brand || s.host}
														</p>
														{s.brand && s.brand !== s.host && (
															<p
																className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground"
																title={s.host}
															>
																{s.host}
															</p>
														)}
													</div>
													<RouteBadge route={route} />
												</div>
												<div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
													{s.category ? (
														<CategoryTag category={s.category} />
													) : (
														<span />
													)}
													<span className="font-medium text-foreground">
														{s.total_bytes > 0
															? formatBytes(s.total_bytes)
															: `${s.hits} 次`}
													</span>
												</div>
											</div>
										);
									})}
								</div>
							)}
						</Section>
					</div>
				)}

				{detailTab === "sites" && (
					<TopSitesSection
						actorKey={`${kind}:${actorKey}`}
						topSites={topSites}
						siteMode={siteMode}
						setSiteMode={setSiteMode}
						siteSort={siteSort}
						setSiteSort={setSiteSort}
						siteRouteFilter={siteRouteFilter}
						setSiteRouteFilter={setSiteRouteFilter}
						siteSearch={siteSearch}
						setSiteSearch={setSiteSearch}
						catFilter={catFilter}
						setCatFilter={setCatFilter}
						expandedBrands={expandedBrands}
						setExpandedBrands={setExpandedBrands}
						categories={categories}
					/>
				)}

				{detailTab === "live" && (
					<Section
						title="正在访问的网站（实时）"
						icon={<Radio className="size-3.5 text-primary" />}
						meta={
							liveSessions.length > 0 ? (
								<span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-medium text-[11px] text-emerald-700 tabular-nums dark:text-emerald-400">
									<StatusDot tone="success" pulse className="size-1.5" />
									{liveSessions.length} 活跃
								</span>
							) : undefined
						}
					>
						{liveSessions.length === 0 ? (
							<div className="flex items-center justify-center gap-2 py-8 text-muted-foreground text-xs">
								<Globe className="size-3.5 opacity-60" aria-hidden="true" />
								<span>当前暂无活跃网站连接</span>
							</div>
						) : (
							<div className="grid gap-2.5 sm:grid-cols-2">
								{liveSessions.map((s) => {
									const title = s.brand || s.host;
									const showHostSub = Boolean(s.brand) && s.brand !== s.host;
									const routeLabel =
										s.outbound || (s.instances ?? []).join(", ") || "—";
									return (
										<div
											key={`${s.actor_key}:${s.host}`}
											className="flex flex-col justify-between rounded-xl border border-border/80 bg-card/30 px-3.5 py-2.5 transition-colors hover:border-border-strong"
										>
											<div className="flex items-start justify-between gap-2">
												<div className="min-w-0">
													<p
														className="truncate font-medium text-xs"
														title={title}
													>
														{title}
													</p>
													{showHostSub && (
														<p
															className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground"
															title={s.host}
														>
															{s.host}
														</p>
													)}
												</div>
												{s.category && <CategoryTag category={s.category} />}
											</div>
											<div className="mt-2.5 flex items-center justify-between gap-2 border-border/50 border-t pt-2 text-[11px] text-muted-foreground">
												<span className="min-w-0 truncate" title={routeLabel}>
													{routeLabel}
												</span>
												<div className="flex shrink-0 items-center gap-2 tabular-nums">
													<span>
														{s.download + s.upload > 0
															? `↓${formatBytes(s.download)} ↑${formatBytes(s.upload)}`
															: `${s.hits} 次`}
													</span>
													<span className="text-muted-foreground/75">
														{relativeTime(s.started_at || s.last_seen_at)}
													</span>
												</div>
											</div>
										</div>
									);
								})}
							</div>
						)}
					</Section>
				)}

				{detailTab === "ip" && (
					<Section
						title="来源 IP 与接入轨迹"
						icon={<Network className="size-3.5 text-muted-foreground" />}
						meta={
							<span className="text-muted-foreground text-xs tabular-nums">
								{ipTrail.length} 个来源
							</span>
						}
					>
						{ipTrail.length === 0 ? (
							<p className="py-8 text-center text-muted-foreground text-xs">
								暂无 IP 轨迹记录
							</p>
						) : (
							<div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border">
								{ipTrail.map((t) => (
									<div
										key={t.ip}
										className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs transition-colors hover:bg-muted/25"
									>
										<div className="flex min-w-0 flex-wrap items-center gap-2">
											<StatusDot
												tone={t.active ? "success" : "neutral"}
												pulse={t.active}
											/>
											<span className="inline-flex items-center gap-1 font-medium font-mono">
												{t.ip}
												<CopyButton
													text={t.ip}
													className="size-6 rounded text-muted-foreground hover:text-foreground"
												/>
											</span>
											<span
												className={cn(
													"rounded border px-1.5 py-0.5 font-medium text-[10px] leading-tight",
													t.is_public
														? "border-info-line bg-info-muted text-info"
														: "border-border bg-muted/60 text-muted-foreground",
												)}
											>
												{t.is_public ? "公网" : "内网"}
											</span>
											<span className="text-muted-foreground">
												{t.region || "—"}
											</span>
											{(t.instances ?? []).map((inst) => (
												<span
													key={inst}
													className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground"
												>
													{inst}
												</span>
											))}
										</div>
										<div className="flex shrink-0 items-center gap-2.5">
											<StatusBadge
												dot={t.active}
												tone={t.active ? "success" : "neutral"}
												label={t.active ? "活跃" : "离线"}
											/>
											<span className="text-muted-foreground tabular-nums">
												{t.first_seen
													? `${fmtDateTime(t.first_seen)} → ${fmtDateTime(t.last_seen)}`
													: `最后活跃 ${fmtDateTime(t.last_seen)}`}
											</span>
										</div>
									</div>
								))}
							</div>
						)}
					</Section>
				)}
			</div>
		</>
	);
}

// ---------------------------------------------------------------------------
// Section wrapper
// ---------------------------------------------------------------------------

function Section({
	title,
	icon,
	meta,
	action,
	contentClassName,
	children,
}: {
	title: string;
	icon?: ReactNode;
	meta?: ReactNode;
	action?: ReactNode;
	contentClassName?: string;
	children: ReactNode;
}) {
	return (
		<div className="overflow-hidden rounded-xl border border-border bg-background">
			<div className="flex flex-wrap items-center justify-between gap-2 border-border/70 border-b bg-card/30 px-4 py-2.5">
				<div className="flex min-w-0 items-center gap-2">
					{icon}
					<h4 className="truncate font-semibold text-xs">{title}</h4>
					{meta}
				</div>
				{action && <div className="flex items-center gap-2">{action}</div>}
			</div>
			<div className={cn("p-4", contentClassName)}>{children}</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// 24h heatmap section (Domestic ROS + Overseas Mihomo stacked bars)
// ---------------------------------------------------------------------------

const HEATMAP_AXIS_TICKS = [0, 4, 8, 12, 16, 20, 23] as const;

function padHour(h: number): string {
	return String(h).padStart(2, "0");
}

function HeatmapSection({ heatmap }: { heatmap: gateway.HourBucket[] }) {
	const [hoveredHour, setHoveredHour] = useState<number | null>(null);

	const buckets = useMemo(() => {
		const map = new Map<number, gateway.HourBucket>();
		for (const h of heatmap) map.set(h.hour, h);
		return Array.from(
			{ length: 24 },
			(_, i) =>
				map.get(i) ?? {
					hour: i,
					hits: 0,
					bytes: 0,
					domestic_bytes: 0,
					overseas_bytes: 0,
				},
		);
	}, [heatmap]);

	const {
		useBytesScale,
		maxVal,
		totalHits,
		totalBytes,
		totalDom,
		totalOver,
		activeHours,
		peakBucket,
	} = useMemo(() => {
		let maxBytes = 0;
		let maxHits = 0;
		let hits = 0;
		let bytes = 0;
		let dom = 0;
		let over = 0;
		let active = 0;
		let peakBytes: gateway.HourBucket | null = null;
		let peakHits: gateway.HourBucket | null = null;
		for (const b of buckets) {
			hits += b.hits;
			bytes += b.bytes;
			dom += b.domestic_bytes ?? 0;
			over += b.overseas_bytes ?? 0;
			if (b.hits > 0 || b.bytes > 0) active += 1;
			if (b.bytes > maxBytes) {
				maxBytes = b.bytes;
				peakBytes = b;
			}
			if (b.hits > maxHits) {
				maxHits = b.hits;
				peakHits = b;
			}
		}
		const byBytes = maxBytes > 0;
		return {
			useBytesScale: byBytes,
			maxVal: byBytes ? maxBytes : maxHits,
			totalHits: hits,
			totalBytes: bytes,
			totalDom: dom,
			totalOver: over,
			activeHours: active,
			peakBucket: byBytes ? peakBytes : peakHits,
		};
	}, [buckets]);

	const activeBucket =
		hoveredHour !== null ? (buckets[hoveredHour] ?? null) : null;

	const headerReadout = activeBucket ? (
		<span className="font-medium text-foreground text-xs tabular-nums">
			{padHour(activeBucket.hour)}:00–{padHour((activeBucket.hour + 1) % 24)}
			:00
			{activeBucket.bytes > 0
				? ` · ${formatBytes(activeBucket.bytes)}`
				: ` · ${activeBucket.hits} 次`}
			{(activeBucket.domestic_bytes ?? 0) + (activeBucket.overseas_bytes ?? 0) >
				0 &&
				` (内 ${formatBytes(activeBucket.domestic_bytes ?? 0)} / 外 ${formatBytes(activeBucket.overseas_bytes ?? 0)})`}
		</span>
	) : peakBucket && maxVal > 0 ? (
		<span className="text-[11px] text-muted-foreground tabular-nums">
			峰值 {padHour(peakBucket.hour)}:00 ·{" "}
			{peakBucket.bytes > 0
				? formatBytes(peakBucket.bytes)
				: `${peakBucket.hits} 次`}
		</span>
	) : (
		<span className="text-[11px] text-muted-foreground">暂无时段记录</span>
	);

	return (
		<Section
			title="24h 活跃时段分布"
			icon={<Clock className="size-3.5 text-muted-foreground" />}
			action={headerReadout}
		>
			<div>
				<div className="relative h-32">
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 top-0 border-border/50 border-t border-dashed"
					/>
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 top-1/2 border-border/50 border-t border-dashed"
					/>

					<div className="relative flex h-full items-end gap-1">
						{buckets.map((b) => {
							const hasActivity = b.hits > 0 || b.bytes > 0;
							const val = useBytesScale ? b.bytes : b.hits;
							const ratio = maxVal > 0 ? val / maxVal : 0;
							const heightPct = hasActivity
								? Math.max(10, Math.round(ratio * 100))
								: 0;
							const domB = b.domestic_bytes ?? 0;
							const overB = b.overseas_bytes ?? 0;
							const splitTotal = domB + overB;
							const domShare =
								splitTotal > 0 ? Math.round((domB / splitTotal) * 100) : 0;
							const overShare = splitTotal > 0 ? 100 - domShare : 0;
							const isHovered = hoveredHour === b.hour;
							const label = `${padHour(b.hour)}:00 · ${b.hits} 次${b.bytes > 0 ? ` · ${formatBytes(b.bytes)}` : ""}`;

							return (
								<button
									key={b.hour}
									type="button"
									aria-label={label}
									title={label}
									onMouseEnter={() => setHoveredHour(b.hour)}
									onMouseLeave={() => setHoveredHour(null)}
									onFocus={() => setHoveredHour(b.hour)}
									onBlur={() => setHoveredHour(null)}
									className={cn(
										"group relative flex h-full flex-1 items-end rounded-sm px-[1px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring",
										isHovered && "bg-muted/40",
									)}
								>
									{hasActivity ? (
										splitTotal > 0 ? (
											<div
												className={cn(
													"flex w-full flex-col-reverse overflow-hidden rounded-t-sm transition-all",
													isHovered && "brightness-110",
												)}
												style={{ height: `${heightPct}%` }}
											>
												{domShare > 0 && (
													<div
														className="w-full bg-teal-500"
														style={{ height: `${domShare}%` }}
													/>
												)}
												{overShare > 0 && (
													<div
														className="w-full bg-indigo-500"
														style={{ height: `${overShare}%` }}
													/>
												)}
											</div>
										) : (
											<div
												className={cn(
													"w-full rounded-t-sm bg-primary/70 transition-all",
													isHovered && "bg-primary",
												)}
												style={{ height: `${heightPct}%` }}
											/>
										)
									) : (
										<div className="h-[3px] w-full rounded-full bg-border-strong/55" />
									)}
								</button>
							);
						})}
					</div>
				</div>

				<div className="mt-2 flex items-center justify-between text-[10px] text-muted-foreground tabular-nums">
					{HEATMAP_AXIS_TICKS.map((hr) => (
						<span key={hr}>{padHour(hr)}:00</span>
					))}
				</div>

				<div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-border/60 border-t pt-2.5 text-[11px] text-muted-foreground tabular-nums">
					<div className="flex items-center gap-3">
						<span>活跃时段 {activeHours}/24 小时</span>
						{(totalDom > 0 || totalOver > 0) && (
							<span className="inline-flex items-center gap-2">
								<span className="inline-flex items-center gap-1">
									<span className="size-1.5 rounded-full bg-teal-500" />
									国内 {formatBytes(totalDom)}
								</span>
								<span className="inline-flex items-center gap-1">
									<span className="size-1.5 rounded-full bg-indigo-500" />
									国外 {formatBytes(totalOver)}
								</span>
							</span>
						)}
					</div>
					<span>
						总计 {totalHits.toLocaleString()} 次
						{totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : ""}
					</span>
				</div>
			</div>
		</Section>
	);
}

// ---------------------------------------------------------------------------
// Top sites section
// ---------------------------------------------------------------------------

function matchesRouteFilter(route: SiteRoute, filter: RouteFilter): boolean {
	if (filter === "all") return true;
	if (route === "mixed") return true;
	return route === filter;
}

function siteSortScore(
	item: {
		total_bytes: number;
		domestic_bytes?: number;
		overseas_bytes?: number;
		hits: number;
	},
	siteSort: "bytes" | "domestic" | "overseas" | "hits",
) {
	switch (siteSort) {
		case "domestic":
			return item.domestic_bytes ?? 0;
		case "overseas":
			return item.overseas_bytes ?? 0;
		case "hits":
			return item.hits;
		default:
			return item.total_bytes;
	}
}

function TopSitesSection({
	actorKey,
	topSites,
	siteMode,
	setSiteMode,
	siteSort,
	setSiteSort,
	siteRouteFilter,
	setSiteRouteFilter,
	siteSearch,
	setSiteSearch,
	catFilter,
	setCatFilter,
	expandedBrands,
	setExpandedBrands,
	categories,
}: {
	actorKey: string;
	topSites: gateway.SiteVisitSummary[];
	siteMode: "brand" | "flat";
	setSiteMode: (m: "brand" | "flat") => void;
	siteSort: "bytes" | "domestic" | "overseas" | "hits";
	setSiteSort: (s: "bytes" | "domestic" | "overseas" | "hits") => void;
	siteRouteFilter: RouteFilter;
	setSiteRouteFilter: (r: RouteFilter) => void;
	siteSearch: string;
	setSiteSearch: (s: string) => void;
	catFilter: string;
	setCatFilter: (c: string) => void;
	expandedBrands: Set<string>;
	setExpandedBrands: (s: Set<string>) => void;
	categories: gateway.CategoryBreakdown[];
}) {
	const [showAllSites, setShowAllSites] = useState(false);

	useEffect(() => {
		void actorKey;
		void siteMode;
		void catFilter;
		void siteRouteFilter;
		setShowAllSites(false);
	}, [actorKey, siteMode, catFilter, siteRouteFilter]);

	const topCats = useMemo(
		() => categories.filter((c) => c.pct >= 1).map((c) => c.category),
		[categories],
	);

	// Brand-grouped data
	const brandGroups = useMemo(() => {
		const map = new Map<string, BrandGroup>();
		for (const s of topSites) {
			const route = inferSiteRoute(s);
			const key = s.brand || s.host;
			const domB =
				s.domestic_bytes ?? (route === "domestic" ? s.total_bytes : 0);
			const overB =
				s.overseas_bytes ?? (route === "overseas" ? s.total_bytes : 0);
			const existing = map.get(key);
			if (existing) {
				existing.hits += s.hits;
				existing.upload_bytes += s.upload_bytes;
				existing.download_bytes += s.download_bytes;
				existing.total_bytes += s.total_bytes;
				existing.domestic_bytes += domB;
				existing.overseas_bytes += overB;
				existing.route = mergeGroupRoute(existing.route, route);
				if (s.last_seen_at > existing.last_seen_at) {
					existing.last_seen_at = s.last_seen_at;
				}
				existing.subdomains.push(s);
			} else {
				map.set(key, {
					brand: key,
					category: s.category,
					route,
					hits: s.hits,
					upload_bytes: s.upload_bytes,
					download_bytes: s.download_bytes,
					total_bytes: s.total_bytes,
					domestic_bytes: domB,
					overseas_bytes: overB,
					last_seen_at: s.last_seen_at,
					subdomains: [s],
				});
			}
		}
		return Array.from(map.values()).sort(
			(a, b) =>
				siteSortScore(b, siteSort) - siteSortScore(a, siteSort) ||
				b.total_bytes - a.total_bytes ||
				b.hits - a.hits,
		);
	}, [topSites, siteSort]);

	const filteredBrands = useMemo(() => {
		let list = brandGroups;
		if (siteRouteFilter !== "all") {
			list = list.filter((g) => matchesRouteFilter(g.route, siteRouteFilter));
		}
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
	}, [brandGroups, siteRouteFilter, catFilter, siteSearch]);

	const filteredFlat = useMemo(() => {
		let list = [...topSites].sort(
			(a, b) =>
				siteSortScore(b, siteSort) - siteSortScore(a, siteSort) ||
				b.total_bytes - a.total_bytes ||
				b.hits - a.hits,
		);
		if (siteRouteFilter !== "all") {
			list = list.filter((s) =>
				matchesRouteFilter(inferSiteRoute(s), siteRouteFilter),
			);
		}
		if (catFilter) list = list.filter((s) => s.category === catFilter);
		if (siteSearch) {
			const q = siteSearch.toLowerCase();
			list = list.filter(
				(s) =>
					s.host.toLowerCase().includes(q) ||
					s.brand?.toLowerCase().includes(q),
			);
		}
		return list;
	}, [topSites, siteSort, siteRouteFilter, catFilter, siteSearch]);

	const maxBrandVal = useMemo(() => {
		let max = 1;
		for (const g of filteredBrands) {
			const val = siteSortScore(g, siteSort) || g.hits;
			if (val > max) max = val;
		}
		return max;
	}, [filteredBrands, siteSort]);

	const toggleExpand = (brand: string) => {
		const next = new Set(expandedBrands);
		if (next.has(brand)) next.delete(brand);
		else next.add(brand);
		setExpandedBrands(next);
	};

	const activeListCount =
		siteMode === "brand" ? filteredBrands.length : filteredFlat.length;
	const expandAll = showAllSites || Boolean(siteSearch.trim());
	const visibleBrands = expandAll
		? filteredBrands
		: filteredBrands.slice(0, INITIAL_SITES_LIMIT);
	const visibleFlat = expandAll
		? filteredFlat
		: filteredFlat.slice(0, INITIAL_SITES_LIMIT);
	const visibleCount =
		siteMode === "brand" ? visibleBrands.length : visibleFlat.length;
	const hasSiteFilters = Boolean(
		catFilter || siteSearch.trim() || siteRouteFilter !== "all",
	);

	return (
		<Section
			title="历史访问网站排行"
			icon={<ArrowDownWideNarrow className="size-3.5 text-muted-foreground" />}
			meta={
				<span className="text-muted-foreground text-xs tabular-nums">
					{activeListCount} 项
				</span>
			}
			action={
				<div className="flex flex-wrap items-center gap-2">
					<SegmentedToggle
						ariaLabel="路线筛选"
						value={siteRouteFilter}
						onChange={setSiteRouteFilter}
						options={[
							{ value: "all", label: "全部路线" },
							{ value: "domestic", label: "国内 · ROS" },
							{ value: "overseas", label: "国外 · Mihomo" },
						]}
					/>
					<SegmentedToggle
						ariaLabel="聚合模式"
						value={siteMode}
						onChange={setSiteMode}
						options={[
							{ value: "brand", label: "按品牌聚合" },
							{ value: "flat", label: "原始域名明细" },
						]}
					/>
				</div>
			}
		>
			<div className="space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<SearchInput
						label="搜索网站"
						placeholder="搜索品牌或域名..."
						value={siteSearch}
						onChange={(v) => setSiteSearch(v)}
						onClear={() => setSiteSearch("")}
						className="h-8 w-full max-w-none text-xs sm:w-56"
					/>
					<SegmentedToggle
						ariaLabel="排序方式"
						value={siteSort}
						onChange={setSiteSort}
						options={[
							{ value: "bytes", label: "总流量" },
							{ value: "domestic", label: "按国内" },
							{ value: "overseas", label: "按国外" },
							{ value: "hits", label: "按次数" },
						]}
					/>
				</div>

				{/* Category filter chips */}
				{topCats.length > 0 && (
					<div className="flex flex-wrap items-center gap-1.5">
						<button
							type="button"
							aria-pressed={catFilter === ""}
							onClick={() => setCatFilter("")}
							className={cn(
								"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
								catFilter === ""
									? "border-primary/40 bg-primary/10 font-medium text-primary"
									: "border-border bg-background text-muted-foreground hover:text-foreground",
							)}
						>
							全部
						</button>
						{topCats.map((c) => {
							const active = catFilter === c;
							const style = catStyle(c);
							return (
								<button
									key={c}
									type="button"
									aria-pressed={active}
									onClick={() => setCatFilter(active ? "" : c)}
									className={cn(
										"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
										active
											? "border-primary/40 bg-primary/10 font-medium text-primary"
											: "border-border bg-background text-muted-foreground hover:text-foreground",
									)}
								>
									<span
										aria-hidden="true"
										className={cn("size-1.5 rounded-full", style.dot)}
									/>
									{c}
								</button>
							);
						})}
						{catFilter && (
							<button
								type="button"
								onClick={() => setCatFilter("")}
								className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 font-medium text-[11px] text-primary hover:bg-primary/15"
							>
								<span>已筛选: {catFilter}</span>
								<X className="size-3" aria-hidden="true" />
							</button>
						)}
					</div>
				)}

				{siteMode === "brand" ? (
					filteredBrands.length === 0 ? (
						<div className="rounded-xl border border-border/80 bg-card/20 py-8 text-center text-muted-foreground text-xs">
							<p>
								{hasSiteFilters
									? "当前筛选条件下无匹配网站"
									: "暂无访问网站记录"}
							</p>
							{hasSiteFilters && (
								<Button
									size="sm"
									variant="outline"
									className="mt-3"
									onClick={() => {
										setCatFilter("");
										setSiteSearch("");
										setSiteRouteFilter("all");
									}}
								>
									重置筛选
								</Button>
							)}
						</div>
					) : (
						<div className="overflow-hidden rounded-xl border border-border">
							<div className="flex items-center gap-2 border-border border-b bg-muted/40 px-3 py-2 font-medium text-[11px] text-muted-foreground">
								<span className="size-3.5 shrink-0" />
								<span className="min-w-0 flex-1">网站 / 品牌</span>
								<span className="hidden w-24 sm:block">国内 / 国外</span>
								<span className="w-16 text-right sm:w-20">次数</span>
								<span className="w-20 text-right">流量</span>
								<span className="hidden w-24 text-right md:block">
									最后访问
								</span>
							</div>
							<div className="divide-y divide-border/80">
								{visibleBrands.map((g) => {
									const expanded = expandedBrands.has(g.brand);
									const hasMulti = g.subdomains.length > 1;
									const singleHost =
										!hasMulti &&
										g.subdomains[0]?.host &&
										g.subdomains[0].host !== g.brand
											? g.subdomains[0].host
											: null;
									const val = siteSortScore(g, siteSort) || g.hits;
									const barPct = Math.max(
										4,
										Math.round((val / maxBrandVal) * 100),
									);
									const splitSum = g.domestic_bytes + g.overseas_bytes;
									const domPct =
										splitSum > 0
											? Math.round((g.domestic_bytes / splitSum) * 100)
											: 0;
									const overPct = splitSum > 0 ? 100 - domPct : 0;
									const sortedSubs = hasMulti
										? [...g.subdomains].sort(
												(a, b) =>
													siteSortScore(b, siteSort) -
														siteSortScore(a, siteSort) ||
													b.total_bytes - a.total_bytes ||
													b.hits - a.hits,
											)
										: [];

									return (
										<div key={g.brand}>
											<button
												type="button"
												aria-expanded={hasMulti ? expanded : undefined}
												className={cn(
													"flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs transition-colors",
													hasMulti
														? "cursor-pointer hover:bg-muted/35"
														: "cursor-default hover:bg-muted/20",
												)}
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
												<div className="flex min-w-0 flex-1 items-center gap-2">
													<div className="min-w-0">
														<div className="flex flex-wrap items-center gap-1.5">
															<span
																className="truncate font-medium"
																title={g.brand}
															>
																{g.brand}
															</span>
															<RouteBadge route={g.route} />
															{hasMulti && (
																<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground tabular-nums">
																	{g.subdomains.length} 域名
																</span>
															)}
														</div>
														{singleHost && (
															<p className="truncate font-mono text-[10px] text-muted-foreground">
																{singleHost}
															</p>
														)}
													</div>
													{g.category && (
														<CategoryTag
															category={g.category}
															className="ml-auto"
														/>
													)}
												</div>
												<div className="hidden w-24 items-center sm:flex">
													<div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted/70">
														{splitSum > 0 ? (
															<div
																className="flex h-full overflow-hidden rounded-full"
																style={{ width: `${barPct}%` }}
															>
																{domPct > 0 && (
																	<div
																		className="h-full bg-teal-500"
																		style={{ width: `${domPct}%` }}
																	/>
																)}
																{overPct > 0 && (
																	<div
																		className="h-full bg-indigo-500"
																		style={{ width: `${overPct}%` }}
																	/>
																)}
															</div>
														) : (
															<div
																className={cn(
																	"h-full rounded-full",
																	catStyle(g.category).bar,
																)}
																style={{ width: `${barPct}%` }}
															/>
														)}
													</div>
												</div>
												<span className="w-16 text-right text-muted-foreground tabular-nums sm:w-20">
													{g.hits} 次
												</span>
												<span className="w-20 text-right font-medium tabular-nums">
													{bytesOrDash(g.total_bytes)}
												</span>
												<span className="hidden w-24 text-right text-muted-foreground tabular-nums md:block">
													{fmtDateTime(g.last_seen_at)}
												</span>
											</button>
											{expanded && (
												<div className="divide-y divide-border/50 border-border/60 border-t bg-muted/20">
													{sortedSubs.map((s) => (
														<div
															key={s.host}
															className="flex items-center gap-2 py-1.5 pr-3 pl-9 text-[11px]"
														>
															<span
																className="min-w-0 flex-1 truncate font-mono text-muted-foreground"
																title={s.host}
															>
																{s.host}
															</span>
															<RouteBadge route={inferSiteRoute(s)} />
															<span className="hidden w-24 sm:block" />
															<span className="w-16 text-right text-muted-foreground tabular-nums sm:w-20">
																{s.hits} 次
															</span>
															<span className="w-20 text-right text-muted-foreground tabular-nums">
																{bytesOrDash(s.total_bytes)}
															</span>
															<span className="hidden w-24 text-right text-muted-foreground tabular-nums md:block">
																{fmtDateTime(s.last_seen_at)}
															</span>
														</div>
													))}
												</div>
											)}
										</div>
									);
								})}
							</div>
						</div>
					)
				) : filteredFlat.length === 0 ? (
					<div className="rounded-xl border border-border/80 bg-card/20 py-8 text-center text-muted-foreground text-xs">
						<p>
							{hasSiteFilters ? "当前筛选条件下无匹配域名" : "暂无访问域名记录"}
						</p>
						{hasSiteFilters && (
							<Button
								size="sm"
								variant="outline"
								className="mt-3"
								onClick={() => {
									setCatFilter("");
									setSiteSearch("");
									setSiteRouteFilter("all");
								}}
							>
								重置筛选
							</Button>
						)}
					</div>
				) : (
					<div className="overflow-x-auto rounded-xl border border-border bg-background">
						<table className="w-full text-xs">
							<thead>
								<tr className="border-border border-b bg-muted/50 text-left text-muted-foreground text-xs">
									<th className="px-3 py-2 font-medium">域名</th>
									<th className="px-3 py-2 font-medium">品牌</th>
									<th className="px-3 py-2 font-medium">路线</th>
									<th className="px-3 py-2 font-medium">分类</th>
									<th className="px-3 py-2 text-right font-medium">次数</th>
									<th className="px-3 py-2 text-right font-medium">
										国内 · ROS
									</th>
									<th className="px-3 py-2 text-right font-medium">
										国外 · Mihomo
									</th>
									<th className="px-3 py-2 text-right font-medium">总流量</th>
									<th className="px-3 py-2 text-right font-medium">最后访问</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-border/80">
								{visibleFlat.map((s) => {
									const route = inferSiteRoute(s);
									const domB =
										s.domestic_bytes ??
										(route === "domestic" ? s.total_bytes : 0);
									const overB =
										s.overseas_bytes ??
										(route === "overseas" ? s.total_bytes : 0);
									return (
										<tr
											key={s.host}
											className="transition-colors hover:bg-muted/35"
										>
											<td
												className="max-w-[200px] truncate px-3 py-2 font-mono"
												title={s.host}
											>
												{s.host}
											</td>
											<td className="px-3 py-2">{s.brand || "—"}</td>
											<td className="px-3 py-2">
												<RouteBadge route={route} />
											</td>
											<td className="px-3 py-2">
												{s.category ? (
													<CategoryTag category={s.category} />
												) : (
													"—"
												)}
											</td>
											<td className="px-3 py-2 text-right tabular-nums">
												{s.hits}
											</td>
											<td className="px-3 py-2 text-right text-teal-700 tabular-nums dark:text-teal-400">
												{bytesOrDash(domB)}
											</td>
											<td className="px-3 py-2 text-right text-indigo-700 tabular-nums dark:text-indigo-400">
												{bytesOrDash(overB)}
											</td>
											<td className="px-3 py-2 text-right font-medium tabular-nums">
												{bytesOrDash(s.total_bytes)}
											</td>
											<td className="px-3 py-2 text-right text-muted-foreground tabular-nums">
												{fmtDateTime(s.last_seen_at)}
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				)}

				{activeListCount > INITIAL_SITES_LIMIT && !siteSearch.trim() && (
					<div className="flex items-center justify-between border-border/60 border-t pt-2.5 text-muted-foreground text-xs">
						<span className="tabular-nums">
							已显示 {visibleCount} / 共 {activeListCount} 项
						</span>
						<button
							type="button"
							onClick={() => setShowAllSites((v) => !v)}
							className="font-medium text-primary hover:underline"
						>
							{showAllSites
								? "收起列表"
								: `展开其余 ${activeListCount - INITIAL_SITES_LIMIT} 项`}
						</button>
					</div>
				)}
			</div>
		</Section>
	);
}
