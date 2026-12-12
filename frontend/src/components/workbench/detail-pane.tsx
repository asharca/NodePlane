import { useQueryClient } from "@tanstack/react-query";
import { Download, Play, PlayCircle, RefreshCw, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { DebugPanel, type NodeDebug } from "@/components/debug-panel";
import { RequestError } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { DetailHeader } from "@/components/workbench/detail-header";
import { ProgressPanel } from "@/components/workbench/progress-panel";
import { ResultsSection } from "@/components/workbench/results-section";
import { loadCheckOptions } from "@/lib/checkOptions";
import { isApiError } from "@/lib/client";
import type { checker, subscription } from "@/lib/client.gen";
import { toast } from "@/lib/toast";
import type { InflightNode, SSEConnection, SSEProgress } from "@/queries";
import {
	queryKeys,
	useCancelCheck,
	useExportLogs,
	useJobs,
	useNodes,
	useRefreshSubscription,
	useResults,
	useRules,
	useSetNodeEnabled,
	useTriggerCheck,
} from "@/queries";

type Subscription = subscription.Subscription;

export function DetailPane({
	sub,
	activeJobId,
	progress,
	logEntries,
	debugData,
	connection,
	inflight,
	selectedJobId,
	onSelectJob,
	onRunStarted,
	onEdit,
	onToggleEnabled,
	onDelete,
	onBack,
}: {
	sub: Subscription;
	activeJobId: string | null;
	progress: SSEProgress | null;
	logEntries: SSEProgress[];
	debugData: NodeDebug[];
	connection: SSEConnection;
	inflight: InflightNode[];
	selectedJobId: string | null;
	onSelectJob: (jobId: string | null) => void;
	onRunStarted: (jobId: string) => void;
	onEdit: () => void;
	onToggleEnabled: () => void;
	onDelete: () => void;
	onBack: () => void;
}) {
	const jobsQuery = useJobs(sub.id, { Limit: 20 });
	const rulesQuery = useRules();
	const resultsQuery = useResults(sub.id, selectedJobId);
	const cancelMut = useCancelCheck(sub.id);
	const toggleNodeMut = useSetNodeEnabled(sub.id);
	const refreshSubMut = useRefreshSubscription(sub.id);
	const qc = useQueryClient();
	const nodesQuery = useNodes(sub.id);
	const triggerMut = useTriggerCheck();

	// On the default "Latest result" view, the node list is the source of truth.
	const showNodeList = selectedJobId === null;

	// Refetch the node list once a run finishes so live overlay reconciles with
	// the persisted latest-per-node state.
	useEffect(() => {
		if (progress?.done) {
			qc.invalidateQueries({ queryKey: queryKeys.nodes(sub.id) });
		}
	}, [progress?.done, qc, sub.id]);

	// Map a Node (superset) to the NodeResult shape the table renders.
	const nodeResults: checker.NodeResult[] = useMemo(
		() =>
			(nodesQuery.data?.nodes ?? []).map((n) => ({
				node_id: n.node_id,
				node_name: n.node_name,
				node_type: n.node_type,
				enabled: n.enabled,
				alive: n.alive,
				latency_ms: n.latency_ms,
				jitter_ms: n.jitter_ms,
				packet_loss_pct: n.packet_loss_pct,
				speed_kbps: n.speed_kbps,
				upload_speed_kbps: n.upload_speed_kbps,
				country: n.country,
				ip: n.ip,
				server: n.server,
				port: n.port,
				config: n.config,
				platforms: n.platforms,
				traffic_bytes: n.traffic_bytes,
			})),
		[nodesQuery.data],
	);

	// Trigger a check over the given node ids ([] = all), reusing the saved
	// per-group check options.
	const handleCheckNodes = (nodeIds: string[]) => {
		const opts = loadCheckOptions(sub.id);
		triggerMut.mutate(
			{ subscriptionId: sub.id, params: { ...opts, node_ids: nodeIds } },
			{
				onSuccess: (resp) => {
					toast.success(
						nodeIds.length === 0
							? "检测任务已启动"
							: `正在检测选中的 ${nodeIds.length} 个节点`,
					);
					onRunStarted(resp.job_id);
				},
				onError: (e) => {
					if (
						isApiError(e) &&
						(e.code === "failed_precondition" ||
							e.status === 409 ||
							e.status === 412)
					) {
						toast.error("该节点分组已有检测任务正在运行");
						return;
					}
					toast.error(isApiError(e) ? e.message : "启动检测失败");
				},
			},
		);
	};

	const handleRefreshSub = () => {
		refreshSubMut.mutate(undefined, {
			onSuccess: (r) => toast.success(`已从订阅拉取 ${r.count} 个节点`),
			onError: (e) =>
				toast.error(isApiError(e) ? e.message : "拉取订阅节点失败"),
		});
	};

	const running = !!activeJobId && !progress?.done;
	const job = resultsQuery.data?.job;
	const results = resultsQuery.data?.results ?? [];
	const noChecksYet =
		resultsQuery.isError &&
		isApiError(resultsQuery.error) &&
		resultsQuery.error.status === 404;

	const handleCancel = () => {
		if (!activeJobId) return;
		cancelMut.mutate(activeJobId, {
			onSuccess: () => toast.success("检测任务已取消"),
			onError: (e) => toast.error(isApiError(e) ? e.message : "取消失败"),
		});
	};

	const handleToggleNode = (nodeId: string, enabled: boolean) => {
		toggleNodeMut.mutate(
			{ nodeId, enabled },
			{
				onError: (e) =>
					toast.error(isApiError(e) ? e.message : "更新节点状态失败"),
			},
		);
	};

	// Each SSE event already carries a full, inheritance-applied NodeResult
	// (matching GetResults), so live rows render complete — including unlocks
	// and country inherited from prior runs — with no placeholder gaps.
	const streamedResults: checker.NodeResult[] = useMemo(
		() =>
			logEntries
				.filter((e) => e.alive)
				.map((e, i) => ({
					node_id: e.node_id ?? `live-${i}`,
					node_name: e.node_name ?? "",
					node_type: e.node_type ?? "",
					enabled: e.enabled ?? true,
					alive: true,
					latency_ms: e.latency_ms ?? 0,
					jitter_ms: e.jitter_ms ?? 0,
					packet_loss_pct: e.packet_loss_pct ?? 0,
					speed_kbps: e.speed_kbps ?? 0,
					upload_speed_kbps: e.upload_speed_kbps ?? 0,
					country: e.country ?? "",
					ip: e.ip ?? "",
					server: e.server ?? "",
					port: e.port ?? 0,
					config: e.config ?? "",
					platforms: e.platforms ?? {},
					traffic_bytes: e.traffic_bytes ?? 0,
				})),
		[logEntries],
	);

	return (
		<div className="flex h-full min-h-0 flex-col">
			<DetailHeader
				sub={sub}
				jobs={jobsQuery.data?.jobs ?? []}
				selectedJobId={selectedJobId}
				activeJobId={activeJobId}
				onSelectJob={onSelectJob}
				onRunStarted={onRunStarted}
				onEdit={onEdit}
				onToggleEnabled={onToggleEnabled}
				onDelete={onDelete}
				onBack={onBack}
			/>

			<div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 md:p-5">
				{!sub.enabled && !running ? (
					<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning-line bg-warning-muted/40 px-3.5 py-2.5 text-xs">
						<span className="text-foreground">
							该节点分组当前处于<strong>已暂停</strong>
							状态，不会执行定时或手动检测。
						</span>
						<Button size="sm" variant="outline" onClick={onToggleEnabled}>
							立即启用
						</Button>
					</div>
				) : null}

				{running ? (
					<ProgressPanel
						progress={progress}
						logEntries={logEntries}
						connection={connection}
						inflight={inflight}
						cancelPending={cancelMut.isPending}
						onCancel={handleCancel}
					/>
				) : null}

				{debugData.length > 0 ? <DebugPanel data={debugData} /> : null}

				{!running && job ? (
					<div className="flex flex-wrap items-center gap-2 text-xs">
						<Badge
							tone={
								job.status === "completed"
									? "success"
									: job.status === "failed"
										? "danger"
										: "info"
							}
						>
							{job.status === "completed"
								? "已完成"
								: job.status === "failed"
									? "失败"
									: job.status === "cancelled"
										? "已取消"
										: job.status === "running"
											? "检测中"
											: job.status === "queued"
												? "排队中"
												: job.status}
						</Badge>
						<span className="text-muted-foreground tabular-nums">
							{new Date(job.created_at).toLocaleString("zh-CN")}
						</span>
						{selectedJobId ? (
							<Button
								variant="ghost"
								size="sm"
								onClick={() => onSelectJob(null)}
								className="h-6 px-2 text-primary text-xs"
							>
								返回当前节点列表
							</Button>
						) : null}
					</div>
				) : null}

				{running ? (
					streamedResults.length > 0 ? (
						<ResultsSection
							results={streamedResults}
							rules={rulesQuery.data?.rules}
						/>
					) : null
				) : showNodeList ? (
					nodesQuery.isLoading ? (
						<div className="space-y-3">
							<div className="flex flex-wrap gap-2">
								<Skeleton className="h-8 w-20 rounded-lg" />
								<Skeleton className="h-8 w-20 rounded-lg" />
								<Skeleton className="h-8 w-24 rounded-lg" />
							</div>
							<Skeleton className="h-64 w-full rounded-xl" />
						</div>
					) : nodesQuery.isError ? (
						<RequestError
							title="无法加载节点列表"
							description="读取当前分组下的节点数据失败，请重试。"
							onRetry={() => void nodesQuery.refetch()}
							retrying={nodesQuery.isFetching}
						/>
					) : nodeResults.length === 0 ? (
						<EmptyState
							icon={PlayCircle}
							title="当前分组暂无节点"
							description={
								sub.kind === "node"
									? "导入直连分享链接后，节点会显示在这里并支持一键测速。"
									: "先从远程订阅地址拉取节点列表，再发起连通性与解锁检测。"
							}
							action={
								sub.kind === "subscription" && sub.url ? (
									<Button
										loading={refreshSubMut.isPending}
										onClick={handleRefreshSub}
									>
										<RefreshCw className="size-3.5" />
										从订阅拉取节点
									</Button>
								) : null
							}
						/>
					) : (
						<ResultsSection
							results={nodeResults}
							rules={rulesQuery.data?.rules}
							onToggleEnabled={handleToggleNode}
							selectable
							onCheck={handleCheckNodes}
							checkDisabled={!!activeJobId || !sub.enabled}
						/>
					)
				) : resultsQuery.isLoading ? (
					<div className="space-y-3">
						<Skeleton className="h-8 w-2/3 rounded-lg" />
						<Skeleton className="h-56 w-full rounded-xl" />
					</div>
				) : noChecksYet ? (
					<EmptyState
						icon={PlayCircle}
						title="暂无历史检测记录"
						description="发起首次检测后即可查看节点可用性、延迟与平台解锁情况。"
						action={
							sub.enabled ? (
								<Button
									variant="default"
									loading={triggerMut.isPending}
									onClick={() => handleCheckNodes([])}
								>
									<Play className="size-3.5" />
									立即发起检测
								</Button>
							) : null
						}
					/>
				) : resultsQuery.isError ? (
					<RequestError
						title="无法加载历史检测结果"
						description="读取本次检测快照失败，请稍后重试。"
						onRetry={() => void resultsQuery.refetch()}
						retrying={resultsQuery.isFetching}
					/>
				) : (
					<ResultsSection
						results={results}
						rules={rulesQuery.data?.rules}
						onToggleEnabled={handleToggleNode}
					/>
				)}

				{!running ? <ExportLogsDisclosure subscriptionId={sub.id} /> : null}
			</div>
		</div>
	);
}

// Smooth animated progressive disclosure for per-subscription export request logs.
function ExportLogsDisclosure({ subscriptionId }: { subscriptionId: string }) {
	const [open, setOpen] = useState(false);
	const logsQuery = useExportLogs(subscriptionId, { enabled: open });
	const logs = logsQuery.data?.logs ?? [];

	return (
		<Disclosure
			open={open}
			onOpenChange={setOpen}
			icon={<Download size={13} strokeWidth={1.6} />}
			title="订阅拉取记录"
			summary={
				logsQuery.data ? `${logs.length} 条记录` : "展开查看外部客户端拉取历史"
			}
		>
			{logsQuery.isLoading ? (
				<div className="space-y-2">
					<Skeleton className="h-4 w-56" />
					<Skeleton className="h-4 w-44" />
				</div>
			) : logsQuery.isError ? (
				<div className="flex items-center justify-between gap-2 text-danger text-xs">
					<span>拉取记录加载失败</span>
					<Button
						size="sm"
						variant="outline"
						loading={logsQuery.isFetching}
						onClick={() => void logsQuery.refetch()}
					>
						<RotateCcw className="size-3" />
						重试
					</Button>
				</div>
			) : logs.length === 0 ? (
				<p className="text-muted-foreground text-xs">
					暂无外部客户端拉取记录。复制上方导出链接到客户端后，每次拉取都会记录在此。
				</p>
			) : (
				<div className="space-y-1">
					{logs.map((log) => (
						<div
							key={log.id}
							className="flex items-center justify-between py-0.5 font-mono text-[11px] tabular-nums"
						>
							<span className="text-foreground">
								{new Date(log.requested_at).toLocaleString("zh-CN")}
							</span>
							<span className="text-muted-foreground">{log.ip || "—"}</span>
						</div>
					))}
				</div>
			)}
		</Disclosure>
	);
}
