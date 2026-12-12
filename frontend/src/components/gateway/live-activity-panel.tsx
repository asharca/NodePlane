import { Pause, Play, Radio } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { SearchInput } from "@/components/layout-primitives";
import { Table, type TableColumn } from "@/components/motion/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { RequestError } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { gateway } from "@/lib/client.gen";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useTrafficLiveActivity } from "@/queries";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const IP_RE = /^\d+\.\d+\.\d+\.\d+$/;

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

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface LiveActivityPanelProps {
	onSelectActor?: (kind: string, key: string) => void;
	className?: string;
}

const EMPTY_ITEMS: gateway.LiveActivityItem[] = [];

export function LiveActivityPanel({
	onSelectActor,
	className,
}: LiveActivityPanelProps) {
	const [search, setSearch] = useState("");
	const [kind, setKind] = useState("");
	const [hideNoise, setHideNoise] = useState(true);
	const [paused, setPaused] = useState(false);
	const [tableHeight, setTableHeight] = useState(560);
	const tableWrapRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const el = tableWrapRef.current;
		if (!el) return;
		const measure = () => {
			const h = el.getBoundingClientRect().height;
			if (h > 0) {
				setTableHeight(Math.max(360, Math.floor(h - 32)));
			}
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const params: gateway.LiveActivityParams = {
		Kind: kind,
		ActorKey: "",
		Search: search,
		HideNoise: hideNoise,
	};

	const { data, isLoading, isError, isFetching, refetch } =
		useTrafficLiveActivity(params, !paused);

	const items = Array.isArray(data?.items) ? data.items : EMPTY_ITEMS;
	const sources = Array.isArray(data?.sources_status)
		? data.sources_status
		: [];

	const columns = useMemo<TableColumn<gateway.LiveActivityItem>[]>(
		() => [
			{
				key: "actor",
				header: "人 / 设备",
				width: "220px",
				cell: (r) => (
					<button
						type="button"
						className="flex min-w-0 items-start gap-1.5 text-left hover:text-primary"
						onClick={() => onSelectActor?.(r.actor_kind, r.actor_key)}
					>
						<span
							aria-hidden="true"
							className="mt-1.5 size-2 shrink-0 rounded-full bg-emerald-500"
						/>
						<div className="min-w-0 flex-1">
							<div className="flex items-center gap-1">
								<span className="truncate font-bold">
									{r.actor_name || r.actor_key}
								</span>
								{r.actor_site && (
									<Badge tone="neutral" className="shrink-0 text-[10px]">
										{r.actor_site}
									</Badge>
								)}
							</div>
							<p className="truncate font-mono text-[11px] text-muted-foreground">
								{r.source_ip || r.actor_key}
							</p>
						</div>
					</button>
				),
			},
			{
				key: "host",
				header: "正在访问网站",
				cell: (r) => (
					<div className="min-w-0 truncate">
						{r.brand ? (
							<>
								<span className="font-medium">{r.brand}</span>{" "}
								<span className="font-mono text-muted-foreground text-xs">
									{r.host}
								</span>
							</>
						) : (
							<span className="font-mono text-xs">{r.host}</span>
						)}
						{!r.brand && IP_RE.test(r.host) && (
							<span className="ml-1 text-[10px] text-muted-foreground">IP</span>
						)}
					</div>
				),
			},
			{
				key: "category",
				header: "分类",
				width: "100px",
				cell: (r) =>
					r.category ? (
						<Badge tone={CATEGORY_TONE[r.category] ?? "neutral"}>
							{r.category}
						</Badge>
					) : (
						<span className="text-muted-foreground">—</span>
					),
			},
			{
				key: "outbound",
				header: "出站 / 入口",
				width: "180px",
				cell: (r) => {
					const primary = r.outbound || (r.instances ?? []).join(", ") || "—";
					const sub =
						r.rule_group && r.rule_group !== primary ? r.rule_group : null;
					return (
						<div className="min-w-0">
							<p className="truncate text-xs">{primary}</p>
							{sub && (
								<p className="truncate text-[10px] text-muted-foreground">
									{sub}
								</p>
							)}
						</div>
					);
				},
			},
			{
				key: "traffic",
				header: "实时流量 / 次数",
				width: "180px",
				align: "right" as const,
				cell: (r) => {
					if (r.download + r.upload > 0) {
						return (
							<span className="text-xs tabular-nums">
								↓ {formatBytes(r.download)} / ↑ {formatBytes(r.upload)}
							</span>
						);
					}
					const proto = [r.network?.toUpperCase(), r.port]
						.filter(Boolean)
						.join(":");
					return (
						<span className="text-muted-foreground text-xs tabular-nums">
							{r.hits} 次请求
							{proto ? ` · ${proto}` : ""}
						</span>
					);
				},
			},
			{
				key: "active",
				header: "活跃",
				width: "84px",
				align: "right" as const,
				cell: (r) => (
					<span className="text-muted-foreground text-xs">
						{relativeTime(r.started_at || r.last_seen_at)}
					</span>
				),
			},
		],
		[onSelectActor],
	);

	return (
		<section
			aria-label="实时动态 · 正在访问"
			className={cn(
				"flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-background",
				className,
			)}
		>
			<div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-border/70 border-b px-5 py-3.5">
				<div className="min-w-0">
					<div className="flex items-center gap-2">
						<Radio className="size-4 text-primary" aria-hidden="true" />
						<h2 className="font-semibold text-sm">实时动态 · 正在访问</h2>
						<Badge
							tone="neutral"
							className="font-mono text-[11px] tabular-nums"
						>
							{items.length} 条
						</Badge>
					</div>
					<p className="mt-0.5 text-muted-foreground text-xs">
						汇聚内网设备（Mihomo）与全入口远程代理（sing-box /
						Hysteria2）的实时连接与嗅探域名，默认每 4 秒自动刷新。
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{sources.map((s) => (
						<Badge key={s.source} tone={s.available ? "success" : "warning"}>
							{s.label}
						</Badge>
					))}
					<Button
						variant="outline"
						size="sm"
						onClick={() => setPaused((v) => !v)}
					>
						{paused ? (
							<Play className="size-3.5" />
						) : (
							<Pause className="size-3.5" />
						)}
						{paused ? "已暂停" : "已开启实时"}
					</Button>
				</div>
			</div>

			<div className="flex shrink-0 flex-wrap items-center gap-2 border-border/70 border-b bg-muted/15 px-5 py-2.5">
				<SearchInput
					label="搜索用户、IP、品牌或域名"
					placeholder="搜索用户、IP、品牌或域名"
					value={search}
					onChange={(v) => setSearch(v)}
					onClear={() => setSearch("")}
					className="h-8 w-56 text-xs"
				/>
				<Tabs
					value={kind || "all"}
					onValueChange={(v) => setKind(v === "all" ? "" : v)}
					variant="pill"
				>
					<TabsList aria-label="来源类型">
						<TabsTrigger value="all">全部</TabsTrigger>
						<TabsTrigger value="proxy_account">远程用户</TabsTrigger>
						<TabsTrigger value="lan_device">内网设备</TabsTrigger>
					</TabsList>
				</Tabs>
				<Tooltip content="自动过滤系统遥测、心跳包、证书检查与背景更新等噪音域名">
					<Button
						variant={hideNoise ? "default" : "outline"}
						size="sm"
						aria-pressed={hideNoise}
						onClick={() => setHideNoise((v) => !v)}
					>
						隐藏系统背景流量
					</Button>
				</Tooltip>
			</div>

			<div
				ref={tableWrapRef}
				className="flex min-h-0 flex-1 flex-col overflow-hidden p-4"
			>
				{isError && items.length === 0 ? (
					<RequestError
						compact
						title="实时活动数据加载失败"
						onRetry={() => void refetch()}
						retrying={isFetching}
					/>
				) : (
					<Table
						data={items}
						columns={columns}
						getRowId={(r) => `${r.actor_kind}:${r.actor_key}:${r.host}`}
						loading={isLoading}
						height={tableHeight}
						rowHeight={52}
						className="rounded-xl"
						emptyState={
							search.trim() || kind
								? "当前筛选下暂无实时活动"
								: "暂无实时活动数据"
						}
					/>
				)}
			</div>
		</section>
	);
}
