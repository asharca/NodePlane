import { ChevronDown, Play, RotateCcw, SearchX, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { SearchInput } from "@/components/layout-primitives";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { NodeTable } from "@/components/workbench/node-table";
import type { checker } from "@/lib/client.gen";
import { EASE_OUT } from "@/lib/ease";
import {
	BUILTIN_PLATFORMS,
	filterNodes,
	nodeHasPlatform,
	type SortDir,
	type SortKey,
	sortNodes,
} from "@/lib/nodeFilters";
import { cn } from "@/lib/utils";

type NodeResult = checker.NodeResult;
type PlatformRule = checker.PlatformRule;

function Chip({
	children,
	active,
	onClick,
	title,
}: {
	children: ReactNode;
	active?: boolean;
	onClick?: () => void;
	title?: string;
}) {
	if (!onClick) {
		return (
			<span
				title={title}
				className="inline-flex items-center gap-1 rounded-lg bg-muted/55 px-2.5 py-1 text-muted-foreground text-xs tabular-nums"
			>
				{children}
			</span>
		);
	}
	return (
		<button
			type="button"
			aria-pressed={active}
			title={title}
			onClick={onClick}
			className={cn(
				"inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs tabular-nums transition-colors",
				active
					? "border-primary/40 bg-primary/10 text-foreground ring-1 ring-primary/20"
					: "border-border bg-card text-foreground/85 hover:border-border-strong hover:bg-muted/60",
			)}
		>
			{children}
		</button>
	);
}

export function ResultsSection({
	results,
	rules = [],
	onToggleEnabled,
	selectable,
	onCheck,
	checkDisabled,
}: {
	results: NodeResult[];
	rules?: PlatformRule[];
	onToggleEnabled?: (nodeId: string, enabled: boolean) => void;
	// When set, rows are selectable and a contextual bulk action bar appears.
	selectable?: boolean;
	onCheck?: (nodeIds: string[]) => void;
	checkDisabled?: boolean;
}) {
	const reduce = useReducedMotion();
	const [text, setText] = useState("");
	const [aliveOnly, setAliveOnly] = useState(false);
	const [platforms, setPlatforms] = useState<string[]>([]);
	const [sortKey, setSortKey] = useState<SortKey>("latency");
	const [sortDir, setSortDir] = useState<SortDir>("asc");
	const [selected, setSelected] = useState<Set<string>>(new Set());

	// Prune stale selected IDs whenever the underlying node list changes.
	useEffect(() => {
		const validIds = new Set(results.map((r) => r.node_id));
		setSelected((prev) => {
			let changed = false;
			const next = new Set<string>();
			for (const id of prev) {
				if (validIds.has(id)) next.add(id);
				else changed = true;
			}
			return changed ? next : prev;
		});
	}, [results]);

	const toggleSelect = (id: string) =>
		setSelected((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});

	const toggleSelectAll = (ids: string[], select: boolean) =>
		setSelected((prev) => {
			const next = new Set(prev);
			for (const id of ids) {
				if (select) next.add(id);
				else next.delete(id);
			}
			return next;
		});

	const handleSort = (key: SortKey) => {
		if (key === sortKey) {
			setSortDir((d) => (d === "asc" ? "desc" : "asc"));
		} else {
			setSortKey(key);
			setSortDir(key === "speed" ? "desc" : "asc");
		}
	};

	const alive = results.filter((r) => r.alive);
	const avgLatency =
		alive.length > 0
			? Math.round(
					alive.reduce((sum, r) => sum + r.latency_ms, 0) / alive.length,
				)
			: 0;
	const peakSpeed = alive.reduce((max, r) => Math.max(max, r.speed_kbps), 0);

	const ruleNameByKey = useMemo(
		() => Object.fromEntries(rules.map((r) => [r.key, r.name || r.key])),
		[rules],
	);

	// All platform keys, deduped: the seeded default rules reuse builtin keys
	// (youtube, grok, …), so a naive concat produces duplicate React keys.
	const platformKeys = useMemo(
		() => [
			...new Set<string>([...BUILTIN_PLATFORMS, ...rules.map((r) => r.key)]),
		],
		[rules],
	);

	// Unlock counts for clickable summary chips: top platforms with at least one unlocked node.
	const unlockCounts = useMemo(() => {
		return platformKeys
			.map((key) => ({
				key,
				label: ruleNameByKey[key] ?? key,
				count: alive.filter((r) => nodeHasPlatform(r, key)).length,
			}))
			.filter((e) => e.count > 0)
			.sort((a, b) => b.count - a.count)
			.slice(0, 4);
	}, [alive, platformKeys, ruleNameByKey]);

	const visible = useMemo(
		() =>
			sortNodes(
				filterNodes(results, { text, aliveOnly, platforms }),
				sortKey,
				sortDir,
			),
		[results, text, aliveOnly, platforms, sortKey, sortDir],
	);

	const togglePlatform = (key: string) =>
		setPlatforms((prev) =>
			prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key],
		);

	const hasFilters = Boolean(text.trim() || aliveOnly || platforms.length > 0);
	const resetFilters = () => {
		setText("");
		setAliveOnly(false);
		setPlatforms([]);
	};

	return (
		<div className="space-y-3">
			{/* Intent-driven interactive summary chips */}
			<div className="flex flex-wrap items-center gap-2">
				<Tooltip
					content={aliveOnly ? "点击取消“仅看可用”筛选" : "点击只显示可用节点"}
				>
					<Chip active={aliveOnly} onClick={() => setAliveOnly((v) => !v)}>
						可用 <b className="text-success">{alive.length}</b>
					</Chip>
				</Tooltip>
				<Chip>
					不可用 <b className="text-danger">{results.length - alive.length}</b>
				</Chip>
				{avgLatency > 0 ? (
					<Chip title="所有可用节点的平均连通延迟">
						平均延迟 <b>{avgLatency}ms</b>
					</Chip>
				) : null}
				{peakSpeed > 0 ? (
					<Chip title="所有可用节点中测得的最高下载速率">
						峰值下载{" "}
						<b>
							{peakSpeed >= 1024
								? `${(peakSpeed / 1024).toFixed(1)} MB/s`
								: `${peakSpeed} KB/s`}
						</b>
					</Chip>
				) : null}
				{unlockCounts.map((e) => {
					const isActive = platforms.includes(e.key);
					return (
						<Tooltip
							key={e.key}
							content={
								isActive
									? `取消按 ${e.label} 解锁筛选`
									: `点击仅显示解锁 ${e.label} 的节点`
							}
						>
							<Chip active={isActive} onClick={() => togglePlatform(e.key)}>
								{e.label} <b className="text-success">{e.count}</b>
							</Chip>
						</Tooltip>
					);
				})}
			</div>

			{/* Filter bar */}
			<div className="flex flex-wrap items-center gap-2">
				<SearchInput
					label="筛选节点"
					value={text}
					onChange={(v) => setText(v)}
					onClear={() => setText("")}
					placeholder="筛选节点名称、地区或 IP…"
					className="h-8 w-56 text-xs"
				/>
				<button
					type="button"
					aria-pressed={aliveOnly}
					onClick={() => setAliveOnly((v) => !v)}
					className={cn(
						"inline-flex h-8 items-center rounded-lg border px-3 font-medium text-xs transition-colors",
						aliveOnly
							? "border-info-line bg-info-muted text-info"
							: "border-border-strong/75 bg-background text-muted-foreground hover:border-border-strong hover:bg-muted/50",
					)}
				>
					仅看可用
				</button>
				<Popover>
					<PopoverTrigger>
						<button
							type="button"
							className={cn(
								"inline-flex h-8 items-center gap-1 rounded-lg border px-3 font-medium text-xs outline-none transition-colors",
								platforms.length > 0
									? "border-info-line bg-info-muted text-info"
									: "border-border-strong/75 bg-background text-muted-foreground hover:border-border-strong hover:bg-muted/50",
							)}
						>
							解锁筛选{platforms.length > 0 ? ` (${platforms.length})` : ""}
							<ChevronDown size={12} />
						</button>
					</PopoverTrigger>
					<PopoverContent className="w-72">
						<div className="mb-2 flex items-center justify-between gap-2">
							<p className="font-medium text-foreground text-xs">
								仅显示已解锁以下平台的节点
							</p>
							{platforms.length > 0 ? (
								<button
									type="button"
									onClick={() => setPlatforms([])}
									className="text-[11px] text-primary hover:underline"
								>
									清空
								</button>
							) : null}
						</div>
						<div className="flex flex-wrap gap-1.5">
							{platformKeys.map((key) => (
								<button
									key={key}
									type="button"
									aria-pressed={platforms.includes(key)}
									onClick={() => togglePlatform(key)}
									className={cn(
										"rounded-lg border px-2.5 py-1 text-xs transition-colors",
										platforms.includes(key)
											? "border-info-line bg-info-muted text-info"
											: "border-border text-muted-foreground hover:bg-secondary",
									)}
								>
									{ruleNameByKey[key] ?? key}
								</button>
							))}
						</div>
					</PopoverContent>
				</Popover>

				{hasFilters ? (
					<button
						type="button"
						onClick={resetFilters}
						className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-muted-foreground text-xs transition-colors hover:bg-muted/60 hover:text-foreground"
					>
						<RotateCcw className="size-3" />
						重置
					</button>
				) : null}

				<span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
					显示 {visible.length} / {results.length} 个
				</span>
			</div>

			{/* Contextual bulk-selection bar (spatial continuity) */}
			<AnimatePresence>
				{selectable && onCheck && selected.size > 0 ? (
					<motion.div
						initial={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
						animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
						exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
						transition={{ duration: 0.16, ease: EASE_OUT }}
						className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/6 px-3.5 py-2 text-xs"
					>
						<div className="flex items-center gap-2">
							<span className="font-medium text-foreground tabular-nums">
								已选中 {selected.size} 个节点
							</span>
							<button
								type="button"
								onClick={() => setSelected(new Set())}
								className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
							>
								<X className="size-3" />
								清空选择
							</button>
						</div>
						<div className="flex items-center gap-2">
							<Button
								size="sm"
								variant="default"
								disabled={checkDisabled}
								onClick={() => onCheck([...selected])}
							>
								<Play className="size-3" />
								检测选中节点 ({selected.size})
							</Button>
						</div>
					</motion.div>
				) : null}
			</AnimatePresence>

			{visible.length === 0 ? (
				<EmptyState
					icon={SearchX}
					title="没有匹配的节点"
					description="当前筛选条件下未找到符合要求的节点，可放宽或重置筛选条件。"
					action={
						hasFilters ? (
							<Button variant="outline" size="sm" onClick={resetFilters}>
								<RotateCcw className="size-3.5" />
								重置筛选条件
							</Button>
						) : null
					}
				/>
			) : (
				<NodeTable
					results={visible}
					rules={rules}
					sortKey={sortKey}
					sortDir={sortDir}
					onSort={handleSort}
					onToggleEnabled={onToggleEnabled}
					selectable={selectable}
					selectedIds={selected}
					onToggleSelect={toggleSelect}
					onToggleSelectAll={toggleSelectAll}
					onCheckNode={onCheck ? (id) => onCheck([id]) : undefined}
					checkDisabled={checkDisabled}
				/>
			)}
		</div>
	);
}
