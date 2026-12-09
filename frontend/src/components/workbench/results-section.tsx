import { ChevronDown, SearchX } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { NodeTable } from "@/components/workbench/node-table";
import type { checker } from "@/lib/client.gen";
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

function Chip({ children }: { children: ReactNode }) {
	return (
		<span className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-3 py-1 text-xs tabular-nums">
			{children}
		</span>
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
	// When set, rows are selectable and a "Check selected" button appears.
	selectable?: boolean;
	onCheck?: (nodeIds: string[]) => void;
	checkDisabled?: boolean;
}) {
	const [text, setText] = useState("");
	const [aliveOnly, setAliveOnly] = useState(false);
	const [platforms, setPlatforms] = useState<string[]>([]);
	const [sortKey, setSortKey] = useState<SortKey>("latency");
	const [sortDir, setSortDir] = useState<SortDir>("asc");
	const [selected, setSelected] = useState<Set<string>>(new Set());

	const toggleSelect = (id: string) =>
		setSelected((prev) => {
			const next = new Set(prev);
			if (next.has(id)) {
				next.delete(id);
			} else {
				next.add(id);
			}
			return next;
		});
	const toggleSelectAll = (ids: string[], select: boolean) =>
		setSelected((prev) => {
			const next = new Set(prev);
			for (const id of ids) {
				if (select) {
					next.add(id);
				} else {
					next.delete(id);
				}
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

	// All platform keys, deduped: the seeded default rules reuse builtin keys
	// (youtube, grok, …), so a naive concat produces duplicate React keys.
	const platformKeys = useMemo(
		() => [
			...new Set<string>([...BUILTIN_PLATFORMS, ...rules.map((r) => r.key)]),
		],
		[rules],
	);

	// Unlock counts for chips: top platforms with at least one unlocked node.
	const unlockCounts = useMemo(() => {
		return platformKeys
			.map((key) => ({
				key,
				count: alive.filter((r) => nodeHasPlatform(r, key)).length,
			}))
			.filter((e) => e.count > 0)
			.sort((a, b) => b.count - a.count)
			.slice(0, 4);
	}, [alive, platformKeys]);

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

	return (
		<div className="space-y-3">
			{/* Summary chips */}
			<div className="flex flex-wrap gap-2">
				<Chip>
					可用 <b className="text-success">{alive.length}</b>
				</Chip>
				<Chip>
					不可用 <b className="text-danger">{results.length - alive.length}</b>
				</Chip>
				{avgLatency > 0 ? (
					<Chip>
						平均延迟 <b>{avgLatency}ms</b>
					</Chip>
				) : null}
				{peakSpeed > 0 ? (
					<Chip>
						峰值下载{" "}
						<b>
							{peakSpeed >= 1024
								? `${(peakSpeed / 1024).toFixed(1)} MB/s`
								: `${peakSpeed} KB/s`}
						</b>
					</Chip>
				) : null}
				{unlockCounts.map((e) => (
					<Chip key={e.key}>
						{e.key} <b className="text-success">{e.count}</b>
					</Chip>
				))}
			</div>

			{/* Filter bar */}
			<div className="flex flex-wrap items-center gap-2">
				<Input
					value={text}
					onChange={(e) => setText(e.target.value)}
					placeholder="筛选节点名称…"
					className="h-7 w-44 text-xs"
				/>
				<button
					type="button"
					aria-pressed={aliveOnly}
					onClick={() => setAliveOnly((v) => !v)}
					className={cn(
						"rounded-full border px-3 py-1 font-medium text-xs transition-colors",
						aliveOnly
							? "border-info-line bg-info-muted text-info"
							: "border-border text-muted-foreground hover:bg-secondary",
					)}
				>
					仅看可用
				</button>
				<Popover>
					<PopoverTrigger>
						<button
							type="button"
							className={cn(
								"inline-flex items-center gap-1 rounded-full border px-3 py-1 font-medium text-xs outline-none transition-colors",
								platforms.length > 0
									? "border-info-line bg-info-muted text-info"
									: "border-border text-muted-foreground hover:bg-secondary",
							)}
						>
							解锁筛选{platforms.length > 0 ? ` (${platforms.length})` : ""}
							<ChevronDown size={12} />
						</button>
					</PopoverTrigger>
					<PopoverContent className="w-72">
						<p className="mb-2 font-medium text-foreground text-xs">
							仅显示已解锁以下平台的节点
						</p>
						<div className="flex flex-wrap gap-1.5">
							{platformKeys.map((key) => (
								<button
									key={key}
									type="button"
									aria-pressed={platforms.includes(key)}
									onClick={() => togglePlatform(key)}
									className={cn(
										"rounded-full border px-2.5 py-1 text-xs transition-colors",
										platforms.includes(key)
											? "border-info-line bg-info-muted text-info"
											: "border-border text-muted-foreground hover:bg-secondary",
									)}
								>
									{key}
								</button>
							))}
						</div>
					</PopoverContent>
				</Popover>
				{selectable && onCheck ? (
					<button
						type="button"
						disabled={checkDisabled || selected.size === 0}
						onClick={() => onCheck([...selected])}
						className="ml-auto rounded-full border border-info-line bg-info-muted px-3 py-1 font-medium text-info text-xs transition-colors disabled:opacity-40"
					>
						检测选中节点{selected.size > 0 ? ` (${selected.size})` : ""}
					</button>
				) : null}
				<span
					className={cn(
						"text-[11px] text-muted-foreground tabular-nums",
						selectable && onCheck ? "" : "ml-auto",
					)}
				>
					显示 {visible.length} / {results.length} 个
				</span>
			</div>

			{visible.length === 0 ? (
				<EmptyState
					icon={SearchX}
					title="没有匹配的节点"
					description="请放宽上方的筛选条件后重试。"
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
