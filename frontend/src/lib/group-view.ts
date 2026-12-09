import type { checker, subscription } from "@/lib/client.gen";
export type GroupFilter = "all" | "enabled" | "paused";
type GroupPreview = Pick<
	subscription.Subscription,
	"kind" | "url" | "name" | "enabled"
>;
type Snapshot = Pick<
	checker.LatestJobSummary,
	"status" | "available" | "total"
>;
export function groupSourceLabel(
	group: Pick<subscription.Subscription, "kind" | "url">,
): string {
	if (group.kind === "node") return "直连分享链接";
	try {
		const url = new URL(group.url);
		return ["https:", "http:"].includes(url.protocol)
			? url.host
			: "远程订阅";
	} catch {
		return "远程订阅";
	}
}
export function groupDisplayName(
	group: Pick<subscription.Subscription, "kind" | "url" | "name">,
): string {
	return (
		group.name?.trim() ||
		(group.kind === "node" ? "单节点" : groupSourceLabel(group))
	);
}
export function filterGroups<T extends GroupPreview>(
	groups: T[],
	search: string,
	filter: GroupFilter,
): T[] {
	const query = search.trim().toLowerCase();
	return groups.filter(
		(group) =>
			(filter === "all" ||
				(filter === "enabled" ? group.enabled : !group.enabled)) &&
			`${groupDisplayName(group)} ${groupSourceLabel(group)} ${group.kind === "node" ? "单节点 single node" : "订阅 subscription"}`
				.toLowerCase()
				.includes(query),
	);
}
export function summarizeGroups(
	groups: Pick<subscription.Subscription, "id" | "enabled">[],
	latest: Record<string, Snapshot>,
) {
	const jobs = groups.flatMap((group) =>
		latest[group.id] ? [latest[group.id]] : [],
	);
	const completed = jobs.filter((job) => job.status === "completed");
	return {
		total: groups.length,
		enabled: groups.filter((group) => group.enabled).length,
		running: jobs.filter(
			(job) => job.status === "running" || job.status === "queued",
		).length,
		failed: jobs.filter((job) => job.status === "failed").length,
		completed: completed.length,
		available: completed.reduce((sum, job) => sum + job.available, 0),
		checked: completed.reduce((sum, job) => sum + job.total, 0),
	};
}
export function relativeTime(iso: string): string {
	const value = new Date(iso).getTime();
	if (!Number.isFinite(value)) return "时间未知";
	const minutes = Math.floor(Math.max(0, Date.now() - value) / 60_000);
	if (minutes < 1) return "刚刚";
	if (minutes < 60) return `${minutes} 分钟前`;
	if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
	return `${Math.floor(minutes / 1440)} 天前`;
}
