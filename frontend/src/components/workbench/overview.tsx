import { Link } from "@tanstack/react-router";
import {
	ArrowRight,
	CalendarClock,
	Layers3,
	Plus,
	Radar,
	RefreshCw,
	ShieldCheck,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { Card } from "@/components/ui/card";
import { Page, PageHeader } from "@/components/layout-primitives";
import { RequestError } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import type { checker, subscription } from "@/lib/client.gen";
import {
	groupDisplayName,
	groupSourceLabel,
	summarizeGroups,
} from "@/lib/group-view";
import { useRefreshGatewayProviders } from "@/queries";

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
	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-6xl lg:p-8">
				<PageHeader
					headingLevel={2}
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
						<Card>
							<p className="text-xs text-muted-foreground">节点分组</p>
							<p className="mt-3 text-3xl font-semibold tracking-tight tabular-nums">
								{stats.total}
							</p>
							<p className="mt-2 text-xs text-muted-foreground">
								{stats.enabled} 个已启用 · {stats.total - stats.enabled} 个已暂停
							</p>
						</Card>
						<Card>
							<p className="text-xs text-muted-foreground">
								进行中的检测
							</p>
							<p className="mt-3 text-3xl font-semibold tracking-tight tabular-nums">
								{summaryError ? "—" : stats.running}
							</p>
							<p className="mt-2 text-xs text-muted-foreground">
								当前运行或排队中的检测任务
							</p>
						</Card>
						<Card>
							<p className="text-xs text-muted-foreground">
								最近检测可用节点
							</p>
							<p className="mt-3 text-3xl font-semibold tracking-tight tabular-nums">
								{summaryError || !stats.completed ? "—" : stats.available}
								<span className="ml-1 text-base font-normal text-muted-foreground">
									{!summaryError && stats.completed > 0
										? `/ ${stats.checked}`
										: ""}
								</span>
							</p>
							<p className="mt-2 text-xs text-muted-foreground">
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
						<h2 className="text-xl font-semibold tracking-tight">
							汇集并管理您的节点
						</h2>
						<p className="mt-3 max-w-lg text-sm leading-7 text-muted-foreground">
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
							<div className="flex items-center justify-between border-b border-border px-5 py-4">
								<h2 className="text-sm font-semibold">快速进入节点分组</h2>
								<span className="text-xs text-muted-foreground">
									显示 {Math.min(subs.length, 6)} 个
								</span>
							</div>
							<div className="divide-y divide-border">
								{subs.slice(0, 6).map((sub) => (
									<button
										key={sub.id}
										type="button"
										onClick={() => onSelect(sub.id)}
										className="flex w-full items-center gap-3 px-5 py-4 text-left transition-colors hover:bg-muted/40"
									>
										<span
											aria-hidden="true"
											className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground"
										>
											<Layers3 className="size-4" />
										</span>
										<span className="min-w-0 flex-1">
											<span className="block truncate text-sm font-medium">
												{groupDisplayName(sub)}
											</span>
											<span className="mt-1 block truncate text-xs text-muted-foreground">
												{groupSourceLabel(sub)}
											</span>
										</span>
										<Badge tone={sub.enabled ? "success" : "neutral"}>
											{sub.enabled ? "已启用" : "已暂停"}
										</Badge>
										<ArrowRight
											aria-hidden="true"
											className="size-4 shrink-0 text-muted-foreground"
										/>
									</button>
								))}
							</div>
						</Card>
					)
				)}
				<div className="grid gap-4 xl:grid-cols-3">
					{[
						{
							icon: ShieldCheck,
							title: "检测连通性与解锁",
							description:
								"选择任意节点分组发起测速，逐一查看延迟、带宽与流媒体解锁情况。",
						},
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
						<Card key={title} muted className="border-transparent">
							<Icon
								aria-hidden="true"
								className="mb-3 size-5 text-muted-foreground"
							/>
							<h3 className="text-sm font-medium">{title}</h3>
							<p className="mt-2 text-xs leading-6 text-muted-foreground">
								{description}
							</p>
							{to && (
								<Link
									to={to}
									className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-primary"
								>
									立即前往
									<ArrowRight className="size-3" />
								</Link>
							)}
						</Card>
					))}
				</div>
			</Page>
		</div>
	);
}
