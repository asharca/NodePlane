import { ArrowDown, ArrowUp, CheckCircle2, CircleOff } from "lucide-react";
import { useState } from "react";
import { RuleIcon } from "@/components/rule-icon";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip } from "@/components/ui/tooltip";
import { NodeDetailDialog } from "@/components/workbench/node-detail-dialog";
import type { checker } from "@/lib/client.gen";
import { formatBytes, formatSpeed } from "@/lib/format";
import { latencyTone, type SortDir, type SortKey } from "@/lib/nodeFilters";
import { cn } from "@/lib/utils";

type NodeResult = checker.NodeResult;
type PlatformRule = checker.PlatformRule;

const toneText: Record<string, string> = {
	success: "text-success",
	warning: "text-warning",
	danger: "text-danger",
};

const MAX_INLINE_UNLOCK_ICONS = 5;

function Latency({ r }: { r: NodeResult }) {
	if (!r.alive) return <span className="text-muted-foreground/60">—</span>;
	const tone = latencyTone(r.latency_ms);
	const tier =
		tone === "success"
			? "低延迟（优秀）"
			: tone === "warning"
				? "中等延迟"
				: "延迟偏高";
	return (
		<Tooltip content={`连通延迟 ${r.latency_ms}ms · ${tier}`}>
			<span className={cn("font-medium", toneText[tone])}>
				{r.latency_ms}ms
			</span>
		</Tooltip>
	);
}

function UnlockIcons({
	r,
	ruleByKey,
}: {
	r: NodeResult;
	ruleByKey: Record<string, PlatformRule>;
}) {
	const rawEntries = Object.entries(r.platforms ?? {}).filter(
		([, o]) => o?.unlocked,
	);
	// youtube_premium supersedes the plain youtube icon.
	const hasPremium = rawEntries.some(([k]) => k === "youtube_premium");
	const entries = rawEntries.filter(
		([key]) => !(key === "youtube" && hasPremium),
	);

	if (entries.length === 0) {
		return <span className="text-muted-foreground/50 text-xs">—</span>;
	}

	const shown = entries.slice(0, MAX_INLINE_UNLOCK_ICONS);
	const overflow = entries.slice(MAX_INLINE_UNLOCK_ICONS);

	return (
		<div className="flex flex-wrap items-center gap-1.5">
			{shown.map(([key]) => {
				const rule = ruleByKey[key];
				return (
					<RuleIcon
						key={key}
						icon={rule?.icon ?? ""}
						label={rule?.name ?? key}
						size={14}
					/>
				);
			})}
			{overflow.length > 0 ? (
				<Tooltip
					content={`其余解锁：${overflow
						.map(([key]) => ruleByKey[key]?.name ?? key)
						.join("、")}`}
				>
					<span className="inline-flex h-4 items-center rounded-full bg-muted px-1.5 font-mono text-[10px] text-muted-foreground">
						+{overflow.length}
					</span>
				</Tooltip>
			) : null}
		</div>
	);
}

function SortHeader({
	label,
	myKey,
	sortKey,
	sortDir,
	onSort,
	className,
}: {
	label: string;
	myKey: SortKey;
	sortKey: SortKey;
	sortDir: SortDir;
	onSort: (key: SortKey) => void;
	className?: string;
}) {
	const active = sortKey === myKey;
	return (
		<th className={cn("px-3 py-2 text-left", className)}>
			<button
				type="button"
				onClick={() => onSort(myKey)}
				className={cn(
					"inline-flex items-center gap-1 font-medium text-[11px] uppercase tracking-[0.4px] transition-colors",
					active
						? "text-primary"
						: "text-muted-foreground hover:text-foreground",
				)}
			>
				{label}
				{active ? (
					sortDir === "asc" ? (
						<ArrowUp size={11} />
					) : (
						<ArrowDown size={11} />
					)
				) : null}
			</button>
		</th>
	);
}

function EnableToggle({
	r,
	onToggleEnabled,
}: {
	r: NodeResult;
	onToggleEnabled?: (nodeId: string, enabled: boolean) => void;
}) {
	if (!onToggleEnabled) return null;
	const label = r.enabled
		? `导出时已包含 ${r.node_name}（点击排除）`
		: `导出时已排除 ${r.node_name}（点击包含）`;
	return (
		<Tooltip
			content={
				r.enabled
					? "当前包含在导出订阅中（点击排除）"
					: "当前已排除导出（点击恢复包含）"
			}
		>
			<button
				type="button"
				aria-label={label}
				aria-pressed={r.enabled}
				onClick={() => onToggleEnabled(r.node_id, !r.enabled)}
				className={cn(
					"inline-flex size-6 items-center justify-center rounded-md transition-colors hover:bg-secondary",
					r.enabled ? "text-success" : "text-muted-foreground/55",
				)}
			>
				{r.enabled ? (
					<CheckCircle2 className="size-3.5" />
				) : (
					<CircleOff className="size-3.5" />
				)}
			</button>
		</Tooltip>
	);
}

export interface NodeTableProps {
	results: NodeResult[];
	rules?: PlatformRule[];
	sortKey: SortKey;
	sortDir: SortDir;
	onSort: (key: SortKey) => void;
	onToggleEnabled?: (nodeId: string, enabled: boolean) => void;
	// Selection + per-row check (node-list view only).
	selectable?: boolean;
	selectedIds?: Set<string>;
	onToggleSelect?: (nodeId: string) => void;
	onToggleSelectAll?: (visibleIds: string[], select: boolean) => void;
	onCheckNode?: (nodeId: string) => void;
	checkDisabled?: boolean;
}

export function NodeTable({
	results,
	rules = [],
	sortKey,
	sortDir,
	onSort,
	onToggleEnabled,
	selectable,
	selectedIds,
	onToggleSelect,
	onToggleSelectAll,
	onCheckNode,
	checkDisabled,
}: NodeTableProps) {
	const ruleByKey = Object.fromEntries(rules.map((r) => [r.key, r]));
	const [detail, setDetail] = useState<NodeResult | null>(null);
	const allSelected =
		selectable &&
		results.length > 0 &&
		results.every((r) => selectedIds?.has(r.node_id));

	return (
		<>
			{/* Mobile: cards */}
			<div className="space-y-2 md:hidden">
				{results.map((r) => (
					<div
						key={r.node_id}
						className={cn(
							"rounded-xl border border-border bg-card p-3 transition-opacity",
							!r.enabled && "opacity-55",
						)}
					>
						<div className="flex items-center gap-2">
							{selectable ? (
								<Checkbox
									aria-label={`选择 ${r.node_name}`}
									checked={!!selectedIds?.has(r.node_id)}
									onCheckedChange={() => onToggleSelect?.(r.node_id)}
								/>
							) : null}
							<button
								type="button"
								onClick={() => setDetail(r)}
								className="min-w-0 flex-1 truncate text-left font-mono text-foreground text-xs hover:text-primary"
							>
								{r.node_name}
							</button>
							<Badge tone={r.alive ? "success" : "danger"}>
								{r.alive ? "可用" : "不可用"}
							</Badge>
							<EnableToggle r={r} onToggleEnabled={onToggleEnabled} />
							{onCheckNode ? (
								<button
									type="button"
									disabled={checkDisabled}
									onClick={() => onCheckNode(r.node_id)}
									className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-secondary disabled:opacity-40"
								>
									测速
								</button>
							) : null}
						</div>
						<div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
							<span>
								<Latency r={r} />
							</span>
							{r.alive && r.speed_kbps ? (
								<span className="text-foreground">
									↓ {formatSpeed(r.speed_kbps)}
								</span>
							) : null}
							{r.alive && r.upload_speed_kbps ? (
								<span className="text-muted-foreground">
									↑ {formatSpeed(r.upload_speed_kbps)}
								</span>
							) : null}
							{r.traffic_bytes > 0 ? (
								<span className="text-muted-foreground">
									{formatBytes(r.traffic_bytes)}
								</span>
							) : null}
							{r.country ? (
								<span className="text-muted-foreground">{r.country}</span>
							) : null}
						</div>
						<div className="mt-2">
							<UnlockIcons r={r} ruleByKey={ruleByKey} />
						</div>
					</div>
				))}
			</div>

			{/* Desktop: table */}
			<div className="hidden overflow-hidden rounded-xl border border-border bg-background md:block">
				<table className="w-full border-collapse text-[12.5px]">
					<thead>
						<tr className="border-border border-b bg-muted/50">
							{selectable ? (
								<th className="w-8 px-2 py-2">
									<Checkbox
										aria-label="全选"
										checked={!!allSelected}
										onCheckedChange={(checked) =>
											onToggleSelectAll?.(
												results.map((r) => r.node_id),
												checked,
											)
										}
									/>
								</th>
							) : null}
							<th
								className="w-10 px-2 py-2 text-center font-medium text-[11px] text-muted-foreground"
								title="切换是否在导出订阅中包含此节点"
							>
								导出
							</th>
							<SortHeader
								label="节点名称"
								myKey="name"
								sortKey={sortKey}
								sortDir={sortDir}
								onSort={onSort}
							/>
							<SortHeader
								label="延迟"
								myKey="latency"
								sortKey={sortKey}
								sortDir={sortDir}
								onSort={onSort}
							/>
							<SortHeader
								label="↓ 下载"
								myKey="speed"
								sortKey={sortKey}
								sortDir={sortDir}
								onSort={onSort}
							/>
							<th className="hidden px-3 py-2 text-left font-medium text-[11px] text-muted-foreground uppercase tracking-[0.4px] lg:table-cell">
								↑ 上传
							</th>
							<th className="hidden px-3 py-2 text-left font-medium text-[11px] text-muted-foreground uppercase tracking-[0.4px] lg:table-cell">
								流量
							</th>
							<th className="hidden px-3 py-2 text-left font-medium text-[11px] text-muted-foreground uppercase tracking-[0.4px] xl:table-cell">
								地区
							</th>
							<th className="px-3 py-2 text-left font-medium text-[11px] text-muted-foreground uppercase tracking-[0.4px]">
								解锁平台
							</th>
							{onCheckNode ? (
								<th className="px-3 py-2 text-right font-medium text-[11px] text-muted-foreground uppercase tracking-[0.4px]">
									操作
								</th>
							) : null}
						</tr>
					</thead>
					<tbody className="tabular-nums">
						{results.map((r) => (
							<tr
								key={r.node_id}
								className={cn(
									"border-border/70 border-b transition-colors last:border-0 hover:bg-muted/35",
									!r.enabled && "opacity-55",
								)}
							>
								{selectable ? (
									<td className="px-2 py-1.5">
										<Checkbox
											aria-label={`选择 ${r.node_name}`}
											checked={!!selectedIds?.has(r.node_id)}
											onCheckedChange={() => onToggleSelect?.(r.node_id)}
										/>
									</td>
								) : null}
								<td className="px-2 py-1.5 text-center">
									<EnableToggle r={r} onToggleEnabled={onToggleEnabled} />
								</td>
								<td
									className={cn(
										"max-w-56 truncate px-3 py-1.5 font-mono text-[11px]",
										r.alive ? "text-foreground" : "text-muted-foreground/70",
									)}
								>
									<button
										type="button"
										title={`${r.node_name}（点击查看节点详情）`}
										onClick={() => setDetail(r)}
										className="max-w-full truncate text-left hover:text-primary hover:underline"
									>
										{r.node_name}
									</button>
								</td>
								<td className="px-3 py-1.5">
									<Latency r={r} />
								</td>
								<td className="px-3 py-1.5">
									{r.alive && r.speed_kbps ? (
										formatSpeed(r.speed_kbps)
									) : (
										<span className="text-muted-foreground/60">—</span>
									)}
								</td>
								<td className="hidden px-3 py-1.5 text-muted-foreground lg:table-cell">
									{r.alive && r.upload_speed_kbps
										? formatSpeed(r.upload_speed_kbps)
										: "—"}
								</td>
								<td className="hidden px-3 py-1.5 text-muted-foreground lg:table-cell">
									{formatBytes(r.traffic_bytes)}
								</td>
								<td className="hidden px-3 py-1.5 text-muted-foreground xl:table-cell">
									{r.country || "—"}
								</td>
								<td className="px-3 py-1.5">
									<UnlockIcons r={r} ruleByKey={ruleByKey} />
								</td>
								{onCheckNode ? (
									<td className="px-3 py-1.5 text-right">
										<button
											type="button"
											disabled={checkDisabled}
											onClick={() => onCheckNode(r.node_id)}
											className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-40"
										>
											测速
										</button>
									</td>
								) : null}
							</tr>
						))}
					</tbody>
				</table>
			</div>

			<NodeDetailDialog
				result={detail}
				rules={rules}
				open={!!detail}
				onOpenChange={(o) => !o && setDetail(null)}
			/>
		</>
	);
}
