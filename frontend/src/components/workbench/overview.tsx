import { Link } from "@tanstack/react-router";
import {
	ArrowRight,
	CalendarClock,
	Layers3,
	Play,
	Plus,
	Radar,
	RefreshCw,
	ShieldCheck,
} from "lucide-react";
import { useMemo } from "react";
import { Page, PageHeader } from "@/components/layout-primitives";
import { RequestError } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusDot } from "@/components/ui/status-dot";
import { loadCheckOptions } from "@/lib/checkOptions";
import { isApiError } from "@/lib/client";
import type { checker, subscription } from "@/lib/client.gen";
import {
	groupDisplayName,
	groupSourceLabel,
	relativeTime,
	summarizeGroups,
} from "@/lib/group-view";
import { toast } from "@/lib/toast";
import { useRefreshGatewayProviders, useTriggerCheck } from "@/queries";

export function WorkbenchOverview({
	subs,
	latestJobs,
	loading,
	summaryError,
	onRetry,
	onAdd,
	onSelect,
}: {
	subs: subscription.Subscription[];
	latestJobs: Record<string, checker.LatestJobSummary>;
	loading: boolean;
	summaryError: boolean;
	onRetry: () => void;
	onAdd: () => void;
	onSelect: (id: string) => void;
}) {
	const stats = summarizeGroups(subs, latestJobs);
	const refreshMut = useRefreshGatewayProviders();
	const triggerMut = useTriggerCheck();

	// Context-aware prioritization: running -> failed -> enabled -> paused
	const prioritizedSubs = useMemo(() => {
		const rank = (sub: subscription.Subscription) => {
			const job = latestJobs[sub.id];
			if (job?.status === "running" || job?.status === "queued") return 0;
			if (job?.status === "failed") return 1;
			if (sub.enabled) return 2;
			return 3;
		};
		return [...subs].sort((a, b) => rank(a) - rank(b)).slice(0, 6);
	}, [subs, latestJobs]);

	function handleQuickCheck(
		e: React.MouseEvent,
		sub: subscription.Subscription,
	) {
		e.stopPropagation();
		const opts = loadCheckOptions(sub.id);
		triggerMut.mutate(
			{ subscriptionId: sub.id, params: opts },
			{
				onSuccess: () => {
					toast.success(`已为“${groupDisplayName(sub)}”启动检测`);
					onSelect(sub.id);
				},
				onError: (err) => {
					if (
						isApiError(err) &&
						(err.code === "failed_precondition" ||
							err.status === 409 ||
							err.status === 412)
					) {
						toast.info("该分组已有检测正在运行，正在跳转查看进度");
						onSelect(sub.id);
						return;
					}
					toast.error(isApiError(err) ? err.message : "启动检测失败");
				},
			},
		);
	}

	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-6xl gap-5 lg:p-8">
				<PageHeader
					headingLevel={2}
					className="mb-0"
					title="网络概览"
					description="集中管理节点订阅、质量检测与自动化调度。"
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<Button
								variant="outline"
								loading={refreshMut.isPending}
								onClick={() =>
									refreshMut.mutate([], {
										onSuccess: (res) =>
											toast.success(
												`Mihomo 已同步 ${res.sync_log.providers.length} 个订阅池`,
											),
										onError: (e) =>
											toast.error(
												isApiError(e) ? e.message : "Mihomo 刷新失败",
											),
									})
								}
							>
								<RefreshCw className="size-4" />
								刷新 Mihomo
							</Button>
							<Button onClick={onAdd}>
								<Plus className="size-4" />
								新建节点分组
							</Button>
						</div>
					}
				/>
				{loading ? (
					<div className="grid gap-4 sm:grid-cols-3">
						{[0, 1, 2].map((key) => (
							<Skeleton key={key} className="h-28 rounded-2xl" />
						))}
					</div>
				) : (
					<div className="grid gap-4 sm:grid-cols-3">
						<Card size="compact" className="gap-1.5 p-5">
							<p className="text-muted-foreground text-xs">节点分组</p>
							<p className="mt-1 font-semibold text-3xl tabular-nums tracking-tight">
								{stats.total}
							</p>
							<p className="text-muted-foreground text-xs">
								{stats.enabled} 个已启用 · {stats.total - stats.enabled}{" "}
								个已暂停
							</p>
						</Card>
						<Card size="compact" className="gap-1.5 p-5">
							<p className="text-muted-foreground text-xs">进行中的检测</p>
							<p className="mt-1 font-semibold text-3xl tabular-nums tracking-tight">
								{summaryError ? "—" : stats.running}
							</p>
							<p className="text-muted-foreground text-xs">
								当前运行或排队中的检测任务
							</p>
						</Card>
						<Card size="compact" className="gap-1.5 p-5">
							<p className="text-muted-foreground text-xs">最近检测可用节点</p>
							<p className="mt-1 font-semibold text-3xl tabular-nums tracking-tight">
								{summaryError || !stats.completed ? "—" : stats.available}
								<span className="ml-1 font-normal text-base text-muted-foreground">
									{!summaryError && stats.completed > 0
										? `/ ${stats.checked}`
										: ""}
								</span>
							</p>
							<p className="text-muted-foreground text-xs">
								基于最近一次完整检测快照，非实时状态
							</p>
						</Card>
					</div>
				)}
				{summaryError && (
					<RequestError
						title="检测摘要暂不可用"
						description="节点分组列表仍可正常查看，点击重试以获取最新检测状态。"
						onRetry={onRetry}
					/>
				)}
				{!loading && subs.length === 0 ? (
					<Card className="relative overflow-hidden bg-muted/25 p-6 sm:p-8">
						<div className="mb-5 inline-flex size-12 items-center justify-center rounded-2xl border border-primary/15 bg-primary/10 text-primary">
							<Layers3 className="size-6" />
						</div>
						<h2 className="font-semibold text-xl tracking-tight">
							汇集并管理您的节点
						</h2>
						<p className="mt-3 max-w-lg text-muted-foreground text-sm leading-7">
							添加远程订阅地址或单个分享链接，一键发起检测即可查看节点可用性、延迟、下载吞吐与平台解锁详情。
						</p>
						<Button className="mt-6" onClick={onAdd}>
							创建第一个节点分组
							<ArrowRight className="size-4" />
						</Button>
					</Card>
				) : (
					!loading && (
						<Card padded={false} className="overflow-hidden">
							<div className="flex items-center justify-between border-border border-b px-5 py-4">
								<div>
									<h2 className="font-semibold text-sm">快速进入节点分组</h2>
									<p className="mt-0.5 text-muted-foreground text-xs">
										按运行中与异常优先展示，点击即可进入详情或直接测速
									</p>
								</div>
								<span className="text-muted-foreground text-xs tabular-nums">
									显示 {prioritizedSubs.length} / {subs.length} 个
								</span>
							</div>
							<div className="divide-y divide-border">
								{prioritizedSubs.map((sub) => {
									const latest = latestJobs[sub.id];
									const running =
										latest?.status === "running" || latest?.status === "queued";
									const failed = latest?.status === "failed";
									const tone =
										!sub.enabled || !latest
											? "neutral"
											: running
												? "info"
												: failed
													? "danger"
													: "success";
									const isStartingThis =
										triggerMut.isPending &&
										triggerMut.variables?.subscriptionId === sub.id;

									return (
										<div
											key={sub.id}
											className="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-muted/40"
										>
											<button
												type="button"
												onClick={() => onSelect(sub.id)}
												className="flex min-w-0 flex-1 items-center gap-3 text-left"
											>
												<span
													aria-hidden="true"
													className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground"
												>
													<StatusDot tone={tone} pulse={running} />
												</span>
												<span className="min-w-0 flex-1">
													<span className="block truncate font-medium text-sm">
														{groupDisplayName(sub)}
													</span>
													<span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
														<span className="truncate">
															{groupSourceLabel(sub)}
														</span>
														{latest?.finished_at ? (
															<span>· {relativeTime(latest.finished_at)}</span>
														) : null}
													</span>
												</span>
											</button>

											<div className="flex shrink-0 items-center gap-2">
												{running ? (
													<Badge tone="info">检测中</Badge>
												) : failed ? (
													<Badge tone="danger">检测失败</Badge>
												) : latest?.status === "completed" ? (
													<Badge
														tone={latest.available > 0 ? "success" : "warning"}
													>
														{latest.available}/{latest.total} 可用
													</Badge>
												) : (
													<Badge tone={sub.enabled ? "neutral" : "neutral"}>
														{sub.enabled ? "尚未检测" : "已暂停"}
													</Badge>
												)}

												{sub.enabled && !running ? (
													<Button
														size="sm"
														variant="outline"
														loading={isStartingThis}
														onClick={(e) => handleQuickCheck(e, sub)}
														aria-label={`立即检测 ${groupDisplayName(sub)}`}
														className="hidden h-7 px-2.5 text-xs sm:inline-flex"
													>
														<Play className="size-3" />
														检测
													</Button>
												) : null}

												<Button
													size="icon-sm"
													variant="ghost"
													aria-label={`查看 ${groupDisplayName(sub)}`}
													onClick={() => onSelect(sub.id)}
												>
													<ArrowRight className="size-4 text-muted-foreground" />
												</Button>
											</div>
										</div>
									);
								})}
							</div>
						</Card>
					)
				)}
				<div className="grid gap-4 xl:grid-cols-3">
					<Card size="compact" muted className="gap-1.5 border-transparent p-5">
						<ShieldCheck
							aria-hidden="true"
							className="mb-1 size-5 text-muted-foreground"
						/>
						<h3 className="font-medium text-sm">检测连通性与解锁</h3>
						<p className="flex-1 text-muted-foreground text-xs leading-6">
							选择任意节点分组发起测速，逐一查看延迟、带宽与流媒体解锁情况。
						</p>
						<button
							type="button"
							onClick={() =>
								prioritizedSubs[0] ? onSelect(prioritizedSubs[0].id) : onAdd()
							}
							className="mt-2 inline-flex w-fit items-center gap-1 font-medium text-primary text-xs hover:underline"
						>
							{prioritizedSubs[0] ? "进入节点分组" : "新建节点分组"}
							<ArrowRight className="size-3" />
						</button>
					</Card>
					{[
						{
							icon: CalendarClock,
							title: "定时自动检测",
							description:
								"配置 Cron 定时检测任务，定期刷新节点质量并自动同步。",
							to: "/scheduler" as const,
						},
						{
							icon: Radar,
							title: "自定义平台规则",
							description:
								"查看、编辑并实时调试用于检测平台解锁状态的判定规则。",
							to: "/rules" as const,
						},
					].map(({ icon: Icon, title, description, to }) => (
						<Card
							key={title}
							size="compact"
							muted
							className="gap-1.5 border-transparent p-5"
						>
							<Icon
								aria-hidden="true"
								className="mb-1 size-5 text-muted-foreground"
							/>
							<h3 className="font-medium text-sm">{title}</h3>
							<p className="flex-1 text-muted-foreground text-xs leading-6">
								{description}
							</p>
							<Link
								to={to}
								className="mt-2 inline-flex w-fit items-center gap-1 font-medium text-primary text-xs hover:underline"
							>
								立即前往
								<ArrowRight className="size-3" />
							</Link>
						</Card>
					))}
				</div>
			</Page>
		</div>
	);
}
