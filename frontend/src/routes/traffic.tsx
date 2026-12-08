import { createFileRoute } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Card } from "@/components/asharca/card";
import { Page, PageHeader } from "@/components/asharca/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { formatBytes } from "@/lib/format";
import {
	useClearTraffic,
	useTrafficBreakdown,
	useTrafficSummary,
	useTrafficTimeseries,
} from "@/queries";

export const Route = createFileRoute("/traffic")({
	component: TrafficPage,
});

const RANGES = ["1h", "6h", "24h", "7d", "14d"] as const;
const DIMENSIONS = [
	{ id: "outbound", label: "出站节点" },
	{ id: "rule_group", label: "业务策略组" },
	{ id: "host", label: "目标域名" },
	{ id: "source_ip", label: "来源设备 IP" },
	{ id: "process", label: "进程" },
] as const;

type DimensionId = (typeof DIMENSIONS)[number]["id"];

function TrafficPage() {
	const [range, setRange] = useState<(typeof RANGES)[number]>("24h");
	const [groupBy, setGroupBy] = useState<DimensionId>("outbound");
	const [filters, setFilters] = useState({
		SourceIP: "",
		Host: "",
		Outbound: "",
		RuleGroup: "",
		Process: "",
	});
	const [clearOpen, setClearOpen] = useState(false);

	const rangeParams: gateway.TrafficRangeParams = {
		Range: range,
		...filters,
	};

	const summaryQuery = useTrafficSummary(rangeParams);
	const tsQuery = useTrafficTimeseries(rangeParams);
	const breakdownQuery = useTrafficBreakdown({
		...rangeParams,
		GroupBy: groupBy,
		Limit: 50,
	});
	const clearMut = useClearTraffic();

	const summary = summaryQuery.data;
	const points = tsQuery.data?.points ?? [];
	const rows = breakdownQuery.data?.rows ?? [];
	const maxRowTotal = Math.max(1, ...rows.map((r) => r.total_bytes));

	const applyDrilldown = (label: string) => {
		if (!label || label === "(empty)") return;
		setFilters((prev) => {
			switch (groupBy) {
				case "outbound":
					return { ...prev, Outbound: prev.Outbound === label ? "" : label };
				case "rule_group":
					return { ...prev, RuleGroup: prev.RuleGroup === label ? "" : label };
				case "host":
					return { ...prev, Host: prev.Host === label ? "" : label };
				case "source_ip":
					return { ...prev, SourceIP: prev.SourceIP === label ? "" : label };
				case "process":
					return { ...prev, Process: prev.Process === label ? "" : label };
			}
		});
	};

	const activeFilterEntries = [
		["SourceIP", "来源 IP", filters.SourceIP],
		["Host", "域名", filters.Host],
		["Outbound", "出站节点", filters.Outbound],
		["RuleGroup", "业务组", filters.RuleGroup],
		["Process", "进程", filters.Process],
	].filter(([, , val]) => Boolean(val)) as Array<
		[keyof typeof filters, string, string]
	>;

	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-7xl pb-12">
				<PageHeader
					title="流量统计与历史分析"
					description="由 NodePlane 内置 Go 采集器按分钟去重聚合写入 PostgreSQL，自动按保留周期清理。"
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<div className="flex rounded-xl border border-border bg-muted/40 p-1">
								{RANGES.map((r) => (
									<Button
										key={r}
										size="sm"
										variant={range === r ? "default" : "ghost"}
										className="h-7 px-2.5 text-xs"
										onClick={() => setRange(r)}
									>
										{r}
									</Button>
								))}
							</div>
							<Button
								variant="outline"
								size="sm"
								className="text-danger"
								onClick={() => setClearOpen(true)}
							>
								<Trash2 className="size-3.5" />
								清空历史
							</Button>
						</div>
					}
				/>

				{activeFilterEntries.length > 0 && (
					<div className="mb-4 flex flex-wrap items-center gap-2">
						<span className="text-xs text-muted-foreground">当前下钻筛选：</span>
						{activeFilterEntries.map(([key, label, val]) => (
							<Badge key={key} tone="info" className="gap-1">
								{label}: {val}
								<button
									type="button"
									aria-label={`Remove ${label} filter`}
									onClick={() =>
										setFilters((prev) => ({ ...prev, [key]: "" }))
									}
									className="ml-1 rounded hover:bg-muted"
								>
									<X className="size-3" />
								</button>
							</Badge>
						))}
						<Button
							size="sm"
							variant="ghost"
							onClick={() =>
								setFilters({
									SourceIP: "",
									Host: "",
									Outbound: "",
									RuleGroup: "",
									Process: "",
								})
							}
						>
							重置筛选
						</Button>
					</div>
				)}

				<div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
					<Card className="p-4">
						<span className="text-xs text-muted-foreground">区间下载总量</span>
						<p className="mt-2 flex items-center gap-1.5 text-2xl font-semibold tabular-nums">
							<ArrowDown className="size-4 text-primary" />
							{formatBytes(summary?.download_bytes ?? 0)}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							采样命中 {summary?.conn_hits ?? 0} 次
						</p>
					</Card>
					<Card className="p-4">
						<span className="text-xs text-muted-foreground">区间上传总量</span>
						<p className="mt-2 flex items-center gap-1.5 text-2xl font-semibold tabular-nums">
							<ArrowUp className="size-4 text-muted-foreground" />
							{formatBytes(summary?.upload_bytes ?? 0)}
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							独立域名 {summary?.distinct_hosts ?? 0} · 出站节点{" "}
							{summary?.distinct_outbounds ?? 0}
						</p>
					</Card>
					<Card className="p-4">
						<span className="text-xs text-muted-foreground">Top 业务组 / 出站</span>
						<p className="mt-2 truncate text-sm font-semibold">
							{summary?.top_rule_group || "—"}
						</p>
						<p className="mt-1 truncate text-xs text-muted-foreground">
							主出站：{summary?.top_outbound || "—"}
						</p>
					</Card>
					<Card className="p-4">
						<span className="text-xs text-muted-foreground">存储占⽤与保留</span>
						<p className="mt-2 text-2xl font-semibold tabular-nums">
							{(summary?.approx_table_mb ?? 0).toFixed(2)} MB
						</p>
						<p className="mt-1 text-xs text-muted-foreground">
							保留策略：最近 {summary?.retention_days ?? 14} 天
						</p>
					</Card>
				</div>

				<Card className="mb-6 p-5">
					<div className="mb-3 flex items-center justify-between">
						<div>
							<h3 className="text-sm font-semibold">流量趋势（下载 / 上传）</h3>
							<p className="text-xs text-muted-foreground">
								按 {Math.max(1, Math.round((tsQuery.data?.bucket_seconds ?? 60) / 60))}{" "}
								分钟桶聚合
							</p>
						</div>
					</div>
					{tsQuery.isLoading ? (
						<Skeleton className="h-44 w-full rounded-xl" />
					) : (
						<TrafficChart points={points} />
					)}
				</Card>

				<Card className="p-5">
					<div className="mb-4 flex flex-wrap items-center justify-between gap-2">
						<div className="flex flex-wrap gap-1.5">
							{DIMENSIONS.map((d) => (
								<Button
									key={d.id}
									size="sm"
									variant={groupBy === d.id ? "default" : "ghost"}
									onClick={() => setGroupBy(d.id)}
								>
									{d.label}
								</Button>
							))}
						</div>
						<span className="text-xs text-muted-foreground">
							点击任意行可下钻过滤
						</span>
					</div>

					<div className="overflow-x-auto">
						<table className="w-full text-left text-xs">
							<thead className="border-b border-border text-muted-foreground">
								<tr>
									<th className="py-2 pr-3">名称</th>
									<th className="py-2 pr-3 w-44">占比</th>
									<th className="py-2 pr-3 text-right">下载</th>
									<th className="py-2 pr-3 text-right">上传</th>
									<th className="py-2 text-right">总流量</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-border/60">
								{rows.length === 0 ? (
									<tr>
										<td
											colSpan={5}
											className="py-8 text-center text-muted-foreground"
										>
											当前时间窗口内暂无采集到的流量数据
										</td>
									</tr>
								) : (
									rows.map((r) => {
										const pct = Math.max(
											2,
											Math.round((r.total_bytes / maxRowTotal) * 100),
										);
										return (
											<tr
												key={r.label}
												className="cursor-pointer hover:bg-muted/40"
												onClick={() => applyDrilldown(r.label)}
											>
												<td className="max-w-[280px] truncate py-2.5 pr-3 font-medium">
													{r.label}
												</td>
												<td className="py-2.5 pr-3">
													<div className="h-2 w-full overflow-hidden rounded-full bg-muted">
														<div
															className="h-full rounded-full bg-primary"
															style={{ width: `${pct}%` }}
														/>
													</div>
												</td>
												<td className="py-2.5 pr-3 text-right tabular-nums">
													{formatBytes(r.download_bytes)}
												</td>
												<td className="py-2.5 pr-3 text-right tabular-nums text-muted-foreground">
													{formatBytes(r.upload_bytes)}
												</td>
												<td className="py-2.5 text-right font-semibold tabular-nums">
													{formatBytes(r.total_bytes)}
												</td>
											</tr>
										);
									})
								)}
							</tbody>
						</table>
					</div>
				</Card>

				<ConfirmDialog
					open={clearOpen}
					onOpenChange={setClearOpen}
					title="清空全部历史流量统计？"
					description="将删除 PostgreSQL 中已聚合的分钟级流量记录，不影响 Mihomo 运行与实时连接。"
					confirmLabel="确认清空"
					pending={clearMut.isPending}
					onConfirm={() =>
						clearMut.mutate(undefined, {
							onSuccess: () => {
								toast.success("历史流量统计已清空");
								setClearOpen(false);
							},
							onError: (err) =>
								toast.error(isApiError(err) ? err.message : "清空失败"),
						})
					}
				/>
			</Page>
		</div>
	);
}

function TrafficChart({ points }: { points: gateway.TrafficSeriesPoint[] }) {
	if (points.length === 0) {
		return (
			<div className="grid h-44 place-items-center rounded-xl border border-dashed border-border text-xs text-muted-foreground">
				暂无时间序列数据，待 Mihomo 产生流量后约 15 秒刷新可见。
			</div>
		);
	}
	const maxVal = Math.max(
		1,
		...points.map((p) => p.download_bytes + p.upload_bytes),
	);
	return (
		<div className="space-y-2">
			<div className="flex h-44 items-end gap-1 rounded-xl border border-border/60 bg-background/50 p-3">
				{points.map((p) => {
					const downH = Math.max(
						2,
						Math.round((p.download_bytes / maxVal) * 100),
					);
					const upH = Math.round((p.upload_bytes / maxVal) * 100);
					const label = new Date(p.timestamp).toLocaleTimeString([], {
						hour: "2-digit",
						minute: "2-digit",
					});
					return (
						<div
							key={p.timestamp}
							title={`${label}\n下载: ${formatBytes(p.download_bytes)}\n上传: ${formatBytes(p.upload_bytes)}`}
							className="flex h-full min-w-[4px] flex-1 flex-col justify-end gap-0.5"
						>
							{upH > 0 && (
								<div
									className="w-full rounded-t bg-muted-foreground/45"
									style={{ height: `${upH}%` }}
								/>
							)}
							<div
								className="w-full rounded-t bg-primary/85"
								style={{ height: `${downH}%` }}
							/>
						</div>
					);
				})}
			</div>
			<div className="flex items-center justify-between text-[11px] text-muted-foreground">
				<span>{new Date(points[0].timestamp).toLocaleString()}</span>
				<span className="flex items-center gap-3">
					<span className="inline-flex items-center gap-1">
						<span className="inline-block size-2 rounded-full bg-primary/85" />
						下载
					</span>
					<span className="inline-flex items-center gap-1">
						<span className="inline-block size-2 rounded-full bg-muted-foreground/45" />
						上传
					</span>
				</span>
				<span>
					{new Date(points[points.length - 1].timestamp).toLocaleString()}
				</span>
			</div>
		</div>
	);
}
