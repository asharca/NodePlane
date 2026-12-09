import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Layers3, Pencil, Plus, Power, Trash2 } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { RequestError } from "@/components/request-state";
import { DetailPane } from "@/components/workbench/detail-pane";
import { WorkbenchOverview } from "@/components/workbench/overview";
import { SubList } from "@/components/workbench/sub-list";
import { NodeGroupDialog } from "@/components/workbench/subscription-dialog";
import { isApiError } from "@/lib/client";
import type { subscription } from "@/lib/client.gen";
import { EASE_OUT } from "@/lib/ease";
import { groupDisplayName } from "@/lib/group-view";
import { usePageCommands } from "@/lib/shortcuts";
import { toast } from "@/lib/toast";
import { scheduleUndoableAction } from "@/lib/undo";
import { cn } from "@/lib/utils";
import {
	queryKeys,
	useDeleteSubscription,
	useLatestJobs,
	useSSEProgress,
	useSubscriptions,
	useUpdateSubscription,
} from "@/queries";

const searchSchema = z.object({ sub: z.string().optional() });
export const Route = createFileRoute("/")({
	validateSearch: searchSchema,
	component: WorkbenchPage,
});

function WorkbenchPage() {
	const navigate = useNavigate({ from: "/" });
	const qc = useQueryClient();
	const reduce = useReducedMotion();
	const { sub: selectedFromUrl } = Route.useSearch();
	const [addOpen, setAddOpen] = useState(false);
	const [editOpen, setEditOpen] = useState(false);
	const [activeJobId, setActiveJobId] = useState<string | null>(null);
	const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
	const subsQuery = useSubscriptions();
	const latestQuery = useLatestJobs();
	const subs = subsQuery.data?.subscriptions ?? [];
	const latestJobs = latestQuery.data?.jobs ?? {};
	const selected = subs.find((sub) => sub.id === selectedFromUrl);
	const selectedId = selected?.id ?? null;

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset only when changing groups
	useEffect(() => {
		setActiveJobId(null);
		setSelectedJobId(null);
	}, [selectedId]);

	const latestForSelected = selectedId ? latestJobs[selectedId] : undefined;
	useEffect(() => {
		if (
			latestForSelected &&
			(latestForSelected.status === "running" ||
				latestForSelected.status === "queued")
		)
			setActiveJobId((current) => current ?? latestForSelected.id);
	}, [latestForSelected]);

	const { progress, logEntries, debugData, connection, inflight } =
		useSSEProgress({
			jobId: activeJobId,
			subscriptionId: selectedId ?? "",
			onDone: () => {
				setActiveJobId(null);
				setSelectedJobId(null);
			},
		});

	const liveProgressPct =
		activeJobId && progress?.total
			? ((progress.progress ?? 0) / progress.total) * 100
			: null;

	const updateMut = useUpdateSubscription();
	const deleteMut = useDeleteSubscription();

	const select = useCallback(
		(id: string | null) =>
			navigate({ search: id ? { sub: id } : {}, replace: false }),
		[navigate],
	);

	const handleToggleEnabled = useCallback(() => {
		if (!selected) return;
		const nextEnabled = !selected.enabled;
		updateMut.mutate(
			{
				id: selected.id,
				params: {
					name: selected.name,
					url: selected.url,
					enabled: nextEnabled,
					cron_expr: selected.cron_expr ?? "",
					clear_cron_expr: false,
					export_include_dead: selected.export_include_dead ?? false,
					export_sort: selected.export_sort ?? "speed_desc",
				},
			},
			{
				onSuccess: () =>
					toast.success(nextEnabled ? "已启用节点分组" : "已停用节点分组"),
				onError: (error) =>
					toast.error(isApiError(error) ? error.message : "更新失败"),
			},
		);
	}, [selected, updateMut]);

	// Undo over confirmation: immediately remove optimistically and commit after 6s undo window
	const handleDelete = useCallback(() => {
		if (!selected) return;
		const target = selected;
		const label = groupDisplayName(target);
		const prevSubs = qc.getQueryData<subscription.ListResponse>(
			queryKeys.subscriptions(),
		);
		const prevSelectedId = target.id;

		scheduleUndoableAction({
			title: `已删除节点分组“${label}”`,
			description: "包含该分组下的节点与历史记录 · 6 秒内可撤销",
			undoneTitle: `已恢复节点分组“${label}”`,
			errorTitle: "删除节点分组失败，已恢复",
			durationMs: 6000,
			onOptimistic: () => {
				if (prevSubs) {
					qc.setQueryData<subscription.ListResponse>(
						queryKeys.subscriptions(),
						{
							...prevSubs,
							subscriptions: prevSubs.subscriptions.filter(
								(s) => s.id !== target.id,
							),
						},
					);
				}
				void select(null);
			},
			onUndo: () => {
				if (prevSubs) {
					qc.setQueryData(queryKeys.subscriptions(), prevSubs);
				}
				void select(prevSelectedId);
			},
			onCommit: () => deleteMut.mutateAsync(target.id),
		});
	}, [selected, qc, select, deleteMut]);

	const pageCommands = useMemo(() => {
		const cmds = [
			{
				id: "workbench:new-group",
				label: "新建节点分组",
				description: "添加远程订阅链接或单条节点分享链接",
				keywords: ["add", "create", "subscription", "新建", "分组"],
				icon: <Plus className="size-4" />,
				run: () => setAddOpen(true),
			},
		];
		if (selected) {
			const name = groupDisplayName(selected);
			cmds.push(
				{
					id: "workbench:edit-group",
					label: `编辑当前分组（${name}）`,
					description: "修改名称、订阅地址或高级导出设置",
					keywords: ["edit", "编辑", name],
					icon: <Pencil className="size-4" />,
					run: () => setEditOpen(true),
				},
				{
					id: "workbench:toggle-group",
					label: selected.enabled
						? `停用当前分组（${name}）`
						: `启用当前分组（${name}）`,
					description: "即时切换该分组的启停状态",
					keywords: ["toggle", "enable", "pause", "启用", "停用", name],
					icon: <Power className="size-4" />,
					run: handleToggleEnabled,
				},
				{
					id: "workbench:delete-group",
					label: `删除当前分组（${name}）`,
					description: "删除后 6 秒内可撤销恢复",
					keywords: ["delete", "remove", "删除", name],
					icon: <Trash2 className="size-4" />,
					run: handleDelete,
				},
				{
					id: "workbench:back-overview",
					label: "返回网络概览",
					description: "查看全部节点分组汇总状态",
					keywords: ["overview", "back", "概览"],
					icon: <Layers3 className="size-4" />,
					run: () => void select(null),
				},
			);
		}
		return cmds;
	}, [selected, handleToggleEnabled, handleDelete, select]);

	usePageCommands("workbench", pageCommands);

	if (subsQuery.isError && !subsQuery.data)
		return (
			<RequestError
				title="无法加载节点分组"
				onRetry={() => void subsQuery.refetch()}
				retrying={subsQuery.isFetching}
			/>
		);

	return (
		<div className="flex h-full min-h-0">
			<div
				className={cn(
					"h-full w-full min-w-0 border-border/70 md:w-[280px] md:shrink-0 md:border-r xl:w-[310px]",
					selectedId ? "hidden md:block" : "block",
				)}
			>
				<SubList
					subs={subs}
					latestJobs={latestJobs}
					loading={subsQuery.isLoading}
					selectedId={selectedId}
					liveProgressPct={liveProgressPct}
					onSelect={(id) => void select(id)}
					onAdd={() => setAddOpen(true)}
				/>
			</div>
			<div
				className={cn(
					"h-full min-w-0 flex-1",
					selectedId ? "block" : "hidden md:block",
				)}
			>
				<motion.div
					key={selected ? selected.id : "overview"}
					initial={reduce ? false : { opacity: 0, x: 6 }}
					animate={{ opacity: 1, x: 0 }}
					transition={{ duration: 0.16, ease: EASE_OUT }}
					className="h-full min-h-0"
				>
					{selected ? (
						<DetailPane
							sub={selected}
							activeJobId={activeJobId}
							progress={progress}
							logEntries={logEntries}
							debugData={debugData}
							connection={connection}
							inflight={inflight}
							selectedJobId={selectedJobId}
							onSelectJob={setSelectedJobId}
							onRunStarted={setActiveJobId}
							onEdit={() => setEditOpen(true)}
							onToggleEnabled={handleToggleEnabled}
							onDelete={handleDelete}
							onBack={() => void select(null)}
						/>
					) : (
						<WorkbenchOverview
							subs={subs}
							latestJobs={latestJobs}
							loading={subsQuery.isLoading || latestQuery.isLoading}
							summaryError={latestQuery.isError}
							onRetry={() => void latestQuery.refetch()}
							onAdd={() => setAddOpen(true)}
							onSelect={(id) => void select(id)}
						/>
					)}
				</motion.div>
			</div>
			<NodeGroupDialog open={addOpen} onOpenChange={setAddOpen} />
			<NodeGroupDialog
				open={editOpen}
				onOpenChange={setEditOpen}
				sub={selected ?? null}
			/>
		</div>
	);
}
