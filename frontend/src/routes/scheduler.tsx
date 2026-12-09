import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CalendarClock, Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Page, PageHeader, SearchInput } from "@/components/layout-primitives";
import { RequestError } from "@/components/request-state";
import { ScheduleDialog } from "@/components/schedule-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/client";
import type { scheduler } from "@/lib/client.gen";
import { describeCron, formatUntil, nextRun } from "@/lib/cron";
import { groupDisplayName } from "@/lib/group-view";
import { usePageCommands } from "@/lib/shortcuts";
import { toast } from "@/lib/toast";
import { scheduleUndoableAction } from "@/lib/undo";
import {
	queryKeys,
	useDeleteScheduledJob,
	useLatestJobs,
	useScheduledJobs,
	useSetScheduleEnabled,
	useSubscriptions,
} from "@/queries";

type ScheduledJob = scheduler.ScheduledJob;
export const Route = createFileRoute("/scheduler")({
	component: SchedulerPage,
});
function SchedulerPage() {
	const qc = useQueryClient();
	const [dialogOpen, setDialogOpen] = useState(false);
	const [editing, setEditing] = useState<ScheduledJob | null>(null);
	const [search, setSearch] = useState("");
	const jobsQuery = useScheduledJobs();
	const subsQuery = useSubscriptions();
	const latestQuery = useLatestJobs();
	const jobs = jobsQuery.data?.jobs ?? [];
	const subs = subsQuery.data?.subscriptions ?? [];
	const latestJobs = latestQuery.data?.jobs ?? {};
	const subName = (id: string) => {
		const sub = subs.find((item) => item.id === id);
		return sub ? groupDisplayName(sub) : id.slice(0, 8);
	};
	const toggleMut = useSetScheduleEnabled();
	const deleteMut = useDeleteScheduledJob();
	const visible = jobs.filter((job) =>
		`${subName(job.subscription_id)} ${job.cron_expr} ${describeCron(job.cron_expr)}`
			.toLowerCase()
			.includes(search.trim().toLowerCase()),
	);
	function openNew() {
		setEditing(null);
		setDialogOpen(true);
	}
	function handleToggle(job: ScheduledJob, enabled: boolean) {
		toggleMut.mutate(
			{ id: job.id, enabled },
			{
				onError: (error) =>
					toast.error(isApiError(error) ? error.message : "更新失败"),
			},
		);
	}
	function handleDelete(target: ScheduledJob) {
		const name = subName(target.subscription_id);
		const prev = qc.getQueryData<scheduler.ListResponse>(queryKeys.scheduler());
		scheduleUndoableAction({
			title: `已删除“${name}”的定时任务`,
			description: "停止周期自动检测，节点分组本身不受影响 · 5 秒内可撤销",
			undoneTitle: `已恢复“${name}”的定时任务`,
			errorTitle: "删除定时任务失败，已恢复",
			durationMs: 5500,
			onOptimistic: () => {
				if (prev) {
					qc.setQueryData<scheduler.ListResponse>(queryKeys.scheduler(), {
						...prev,
						jobs: prev.jobs.filter((j) => j.id !== target.id),
					});
				}
			},
			onUndo: () => {
				if (prev) qc.setQueryData(queryKeys.scheduler(), prev);
			},
			onCommit: () => deleteMut.mutateAsync(target.id),
		});
	}

	usePageCommands(
		"scheduler",
		useMemo(
			() => [
				{
					id: "scheduler:new",
					label: "新建定时检测任务",
					description: "为远程订阅分组配置自动 Cron 测速计划",
					keywords: ["cron", "schedule", "new", "定时"],
					icon: <Plus className="size-4" />,
					run: () => {
						setEditing(null);
						setDialogOpen(true);
					},
				},
			],
			[],
		),
	);
	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-6xl gap-5 overflow-visible pb-10">
				<PageHeader
					className="mb-0"
					title="定时检测"
					description="为节点分组配置周期性自动测速与解锁检测，无需人工重复触发。"
					actions={
						<Button
							onClick={openNew}
							disabled={subsQuery.isLoading || subsQuery.isError}
						>
							<Plus className="size-4" />
							新建定时任务
						</Button>
					}
				/>
				{subsQuery.isError && (
					<RequestError
						title="节点分组加载失败"
						description="请先重试加载节点分组，然后再创建或编辑定时任务。"
						onRetry={() => void subsQuery.refetch()}
						retrying={subsQuery.isFetching}
					/>
				)}
				{jobsQuery.isError ? (
					<RequestError
						title="定时任务加载失败"
						onRetry={() => void jobsQuery.refetch()}
						retrying={jobsQuery.isFetching}
					/>
				) : jobsQuery.isLoading ? (
					<div className="space-y-4">
						<Skeleton className="h-28 w-full rounded-2xl" />
						<Skeleton className="h-64 w-full rounded-2xl" />
					</div>
				) : (
					<>
						<div className="grid grid-cols-3 gap-3 sm:gap-4">
							{[
								{ label: "任务总数", value: jobs.length },
								{
									label: "已启用",
									value: jobs.filter((job) => job.enabled).length,
								},
								{
									label: "已暂停",
									value: jobs.filter((job) => !job.enabled).length,
								},
							].map((item) => (
								<Card
									key={item.label}
									size="compact"
									className="gap-1.5 p-4 sm:p-5"
								>
									<p className="text-muted-foreground text-xs">{item.label}</p>
									<p className="mt-1 font-semibold text-2xl tabular-nums tracking-tight">
										{item.value}
									</p>
								</Card>
							))}
						</div>
						<Card padded={false} className="overflow-hidden">
							<div className="flex flex-wrap items-center justify-between gap-3 border-border border-b p-4 sm:px-5">
								<div>
									<h2 className="font-semibold text-sm">周期检测列表</h2>
									<p className="mt-1 text-muted-foreground text-xs">
										下次运行时间为按当前浏览器时区估算。
									</p>
								</div>
								<SearchInput
									label="搜索定时任务"
									value={search}
									placeholder="搜索分组名或 Cron…"
									onChange={(v) => setSearch(v)}
									onClear={() => setSearch("")}
									className="w-full sm:w-60"
								/>
							</div>
							{jobs.length === 0 ? (
								<EmptyState
									icon={CalendarClock}
									title="设置自动周期检测"
									description="为任意远程订阅分组创建定时检测任务，可随时暂停或调整周期。"
									action={
										<Button
											onClick={openNew}
											disabled={subsQuery.isLoading || subsQuery.isError}
										>
											新建定时任务
										</Button>
									}
								/>
							) : visible.length === 0 ? (
								<EmptyState
									icon={CalendarClock}
									title="没有匹配的定时任务"
									description="尝试更换分组名称或 Cron 表达式关键词。"
									action={
										<Button variant="outline" onClick={() => setSearch("")}>
											清空搜索
										</Button>
									}
								/>
							) : (
								<div className="overflow-x-auto">
									<table className="surface-table min-w-[720px]">
										<caption className="sr-only">
											周期检测任务列表、下次运行时间估算及启停控制
										</caption>
										<thead>
											<tr>
												<th scope="col">节点分组</th>
												<th scope="col">执行周期</th>
												<th scope="col">下次运行</th>
												<th scope="col">最近检测状态</th>
												<th scope="col">启用</th>
												<th scope="col">
													<span className="sr-only">操作</span>
												</th>
											</tr>
										</thead>
										<tbody>
											{visible.map((job) => {
												const name = subName(job.subscription_id);
												const next = job.enabled
													? nextRun(job.cron_expr)
													: null;
												const latest = latestJobs[job.subscription_id];
												return (
													<tr key={job.id}>
														<td>
															<button
																type="button"
																disabled={
																	subsQuery.isLoading || subsQuery.isError
																}
																className="max-w-52 truncate text-left font-medium hover:text-primary hover:underline"
																onClick={() => {
																	setEditing(job);
																	setDialogOpen(true);
																}}
															>
																{name}
															</button>
														</td>
														<td>
															<p className="max-w-64 leading-6">
																{describeCron(job.cron_expr)}
															</p>
															<code className="mt-1 inline-block rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
																{job.cron_expr}
															</code>
														</td>
														<td className="whitespace-nowrap">
															<span
																className={
																	job.enabled
																		? "font-medium text-primary"
																		: "text-muted-foreground"
																}
																title={next?.toLocaleString("zh-CN")}
															>
																{next
																	? formatUntil(next)
																	: job.enabled
																		? "不可用"
																		: "已暂停"}
															</span>
														</td>
														<td>
															{latestQuery.isError ? (
																<span className="text-muted-foreground">
																	不可用
																</span>
															) : latestQuery.isLoading ? (
																<Skeleton className="h-5 w-20" />
															) : latest ? (
																<Link
																	to="/"
																	search={{ sub: job.subscription_id }}
																	className="group inline-block space-y-1.5"
																	title="点击前往该节点分组查看详情"
																>
																	<Badge
																		tone={
																			latest.status === "completed"
																				? "success"
																				: latest.status === "failed"
																					? "danger"
																					: "info"
																		}
																	>
																		{latest.status === "completed"
																			? "已完成"
																			: latest.status === "failed"
																				? "失败"
																				: latest.status === "running"
																					? "检测中"
																					: latest.status === "queued"
																						? "排队中"
																						: latest.status}
																	</Badge>
																	<p className="text-[11px] text-muted-foreground group-hover:text-primary group-hover:underline">
																		{new Date(
																			latest.finished_at ?? latest.created_at,
																		).toLocaleString("zh-CN", {
																			month: "numeric",
																			day: "numeric",
																			hour: "2-digit",
																			minute: "2-digit",
																		})}
																	</p>
																</Link>
															) : (
																<span className="text-muted-foreground">
																	尚未检测
																</span>
															)}
														</td>
														<td>
															<Switch
																aria-label={`启用 ${name} 的定时任务`}
																checked={job.enabled}
																onCheckedChange={(value) =>
																	handleToggle(job, value)
																}
																disabled={
																	toggleMut.isPending &&
																	toggleMut.variables?.id === job.id
																}
															/>
														</td>
														<td>
															<div className="flex justify-end gap-1">
																<Button
																	variant="ghost"
																	size="icon-sm"
																	aria-label={`编辑 ${name} 的定时任务`}
																	disabled={
																		subsQuery.isLoading || subsQuery.isError
																	}
																	onClick={() => {
																		setEditing(job);
																		setDialogOpen(true);
																	}}
																>
																	<Pencil className="size-3.5" />
																</Button>
																<Button
																	variant="ghost"
																	size="icon-sm"
																	aria-label={`删除 ${name} 的定时任务`}
																	className="hover:bg-danger-muted hover:text-danger"
																	onClick={() => handleDelete(job)}
																>
																	<Trash2 className="size-3.5" />
																</Button>
															</div>
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>
							)}
						</Card>
					</>
				)}
				<ScheduleDialog
					open={dialogOpen}
					onOpenChange={setDialogOpen}
					subs={subs}
					editing={editing}
				/>
			</Page>
		</div>
	);
}
