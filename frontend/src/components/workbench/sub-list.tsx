import { Inbox, Plus, SearchX } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useState } from "react";
import { SearchInput } from "@/components/layout-primitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { type DotTone, StatusDot } from "@/components/ui/status-dot";
import type { checker, subscription } from "@/lib/client.gen";
import { SPRING_LAYOUT } from "@/lib/ease";
import {
	filterGroups,
	type GroupFilter,
	groupDisplayName,
	groupSourceLabel,
	relativeTime,
} from "@/lib/group-view";
import { cn } from "@/lib/utils";

type Subscription = subscription.Subscription;
type LatestJobSummary = checker.LatestJobSummary;

function dotTone(group: Subscription, latest?: LatestJobSummary): DotTone {
	if (!group.enabled || !latest) return "neutral";
	if (latest.status === "running" || latest.status === "queued") return "info";
	return latest.status === "failed" ? "danger" : "success";
}

export function SubList({
	subs,
	latestJobs,
	loading,
	selectedId,
	liveProgressPct,
	onSelect,
	onAdd,
}: {
	subs: Subscription[];
	latestJobs: Record<string, LatestJobSummary>;
	loading: boolean;
	selectedId: string | null;
	liveProgressPct: number | null;
	onSelect: (id: string) => void;
	onAdd: () => void;
}) {
	const [search, setSearch] = useState("");
	const [filter, setFilter] = useState<GroupFilter>("all");
	const reduce = useReducedMotion();
	const visible = filterGroups(subs, search, filter);
	const filters = [
		{ id: "all", label: "全部" },
		{ id: "enabled", label: "已启用" },
		{ id: "paused", label: "已暂停" },
	] as const;

	return (
		<section
			aria-label="节点分组"
			className="flex h-full min-h-0 flex-col bg-card/60"
		>
			<div className="shrink-0 space-y-4 p-4">
				<div className="flex items-center justify-between gap-2">
					<div className="flex items-center gap-2">
						<h1 className="font-semibold text-sm">节点分组</h1>
						<Badge>{loading ? "…" : subs.length}</Badge>
					</div>
					<Button
						size="icon-sm"
						aria-label="新建节点分组"
						title="新建节点分组"
						onClick={onAdd}
					>
						<Plus className="size-4" />
					</Button>
				</div>
				<SearchInput
					label="搜索节点分组"
					placeholder="搜索分组名称或来源…"
					value={search}
					onChange={(v) => setSearch(v)}
					onClear={() => setSearch("")}
					className="h-9"
				/>
				<fieldset
					aria-label="筛选节点分组"
					className="flex gap-1 rounded-xl border border-border/60 bg-muted/60 p-1"
				>
					{filters.map(({ id, label }) => {
						const active = filter === id;
						return (
							<button
								key={id}
								type="button"
								aria-pressed={active}
								onClick={() => setFilter(id)}
								className={cn(
									"relative min-h-8 min-w-0 flex-1 rounded-lg px-2 font-medium text-xs transition-colors",
									active
										? "text-foreground"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{active ? (
									<motion.span
										layoutId="sublist-filter-pill"
										transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
										aria-hidden="true"
										className="absolute inset-0 rounded-lg bg-background shadow-xs"
									/>
								) : null}
								<span className="relative z-10">{label}</span>
							</button>
						);
					})}
				</fieldset>
			</div>
			<div
				aria-busy={loading}
				className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 pb-3"
			>
				{loading ? (
					[0, 1, 2, 3].map((key) => (
						<div
							key={key}
							className="space-y-3 rounded-xl border border-border/50 p-3.5"
						>
							<Skeleton className="h-4 w-3/4" />
							<Skeleton className="h-3 w-1/2" />
							<Skeleton className="h-3 w-2/3" />
						</div>
					))
				) : visible.length === 0 ? (
					<EmptyState
						icon={subs.length ? SearchX : Inbox}
						title={subs.length ? "没有匹配的分组" : "创建你的第一个节点分组"}
						description={
							subs.length
								? "尝试更换关键词或重置筛选条件。"
								: "添加远程订阅链接或单个分享节点即可开始。"
						}
						className="m-0 border-0 px-2 py-8"
						action={
							subs.length ? (
								<Button
									variant="outline"
									size="sm"
									onClick={() => {
										setSearch("");
										setFilter("all");
									}}
								>
									重置筛选
								</Button>
							) : (
								<Button size="sm" onClick={onAdd}>
									<Plus className="size-3.5" />
									新建分组
								</Button>
							)
						}
					/>
				) : (
					visible.map((sub) => {
						const latest = latestJobs[sub.id];
						const running =
							latest?.status === "running" || latest?.status === "queued";
						const selected = sub.id === selectedId;
						const percent =
							selected && liveProgressPct !== null
								? Math.max(0, Math.min(100, Math.round(liveProgressPct)))
								: null;
						return (
							<button
								key={sub.id}
								type="button"
								aria-pressed={selected}
								onClick={() => onSelect(sub.id)}
								className={cn(
									"group relative w-full rounded-xl border p-3.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
									selected
										? "border-primary/25 bg-background shadow-xs"
										: "border-transparent hover:border-border hover:bg-background/75",
								)}
							>
								<div className="flex items-center gap-2">
									<StatusDot tone={dotTone(sub, latest)} pulse={running} />
									<span className="min-w-0 flex-1 truncate font-semibold text-sm">
										{groupDisplayName(sub)}
									</span>
									{!sub.enabled && (
										<span className="text-[10px] text-muted-foreground">
											已暂停
										</span>
									)}
								</div>
								<p className="mt-1.5 truncate pl-4 text-muted-foreground text-xs">
									{groupSourceLabel(sub)}
								</p>
								<div className="mt-3 flex flex-wrap items-center justify-between gap-2 pl-4">
									<Badge tone={sub.kind === "node" ? "info" : "neutral"}>
										{sub.kind === "node" ? "单节点" : "订阅"}
									</Badge>
									<span
										className={cn(
											"text-[11px] tabular-nums",
											latest?.status === "failed"
												? "text-danger"
												: latest?.status === "completed" &&
														latest.available === 0 &&
														latest.total > 0
													? "text-warning"
													: "text-muted-foreground",
										)}
									>
										{running
											? percent !== null
												? `${percent}%`
												: latest?.status === "queued"
													? "排队中"
													: "检测中"
											: latest?.status === "failed"
												? "检测失败"
												: latest?.status === "completed"
													? `${latest.available}/${latest.total} 可用`
													: "尚未检测"}
									</span>
								</div>
								{running && percent !== null ? (
									<Progress
										value={percent}
										label={`正在检测 ${groupDisplayName(sub)}`}
										className="mt-3 h-1"
									/>
								) : latest?.finished_at ? (
									<p className="mt-2 pl-4 text-[10px] text-muted-foreground">
										最近检测：{relativeTime(latest.finished_at)}
									</p>
								) : null}
							</button>
						);
					})
				)}
			</div>
			<footer className="flex shrink-0 items-center justify-between border-border/60 border-t px-4 py-3 text-[11px] text-muted-foreground">
				<span>
					{loading
						? "正在加载分组…"
						: `共 ${subs.length} 个分组（当前显示 ${visible.length} 个）`}
				</span>
				<span>NodePlane</span>
			</footer>
		</section>
	);
}
