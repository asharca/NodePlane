import { createFileRoute } from "@tanstack/react-router";
import { BellOff, Plus, Send } from "lucide-react";
import { useState } from "react";
import { toast } from "@/lib/toast";
import { NotifyChannelDialog } from "@/components/notify-channel-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/client";
import type { notify } from "@/lib/client.gen";
import {
	useDeleteNotifyChannel,
	useNotifyChannels,
	useTestNotifyChannel,
	useUpdateNotifyChannel,
} from "@/queries";

// notify.Channel is the generated type name
type NotifyChannel = notify.Channel;

export const Route = createFileRoute("/settings/notify")({
	component: NotifySettingsPage,
});

function NotifySettingsPage() {
	const [dialogOpen, setDialogOpen] = useState(false);
	const [editing, setEditing] = useState<NotifyChannel | null>(null);
	const [deleting, setDeleting] = useState<NotifyChannel | null>(null);

	const channelsQuery = useNotifyChannels();
	const channels = channelsQuery.data?.channels ?? [];

	const updateMut = useUpdateNotifyChannel();
	const deleteMut = useDeleteNotifyChannel();
	const testMut = useTestNotifyChannel();

	const handleToggle = (ch: NotifyChannel, enabled: boolean) =>
		updateMut.mutate(
			{
				id: ch.id,
				params: {
					name: ch.name,
					config: ch.config,
					enabled,
					on_check_complete: ch.on_check_complete,
					unlock_cron: ch.unlock_cron,
					platform_alerts: ch.platform_alerts,
				},
			},
			{
				onError: (e) =>
					toast.error(isApiError(e) ? e.message : "更新失败"),
			},
		);

	const handleTest = (ch: NotifyChannel) =>
		testMut.mutate(
			{ id: ch.id, params: { report_type: "check" } },
			{
				onSuccess: () => toast.success(`测试消息已发送至“${ch.name}”`),
				onError: (e) => toast.error(e instanceof Error ? e.message : "测试发送失败"),
			},
		);

	const handleDelete = () => {
		if (!deleting) return;
		deleteMut.mutate(deleting.id, {
			onSuccess: () => {
				toast.success("通知渠道已删除");
				setDeleting(null);
			},
			onError: (e) => toast.error(isApiError(e) ? e.message : "删除失败"),
		});
	};

	return (
		<div className="space-y-4">
			<div className="flex items-center justify-between">
				<p className="text-muted-foreground text-xs">
					通知渠道用于接收检测完成报告、平台失效告警与定时解锁摘要。
				</p>
				<Button
					variant="success"
					size="sm"
					onClick={() => {
						setEditing(null);
						setDialogOpen(true);
					}}
				>
					<Plus size={13} /> 添加渠道
				</Button>
			</div>

			{channelsQuery.isLoading ? (
				<div className="space-y-2">
					<Skeleton className="h-14 w-full" />
					<Skeleton className="h-14 w-full" />
				</div>
			) : channels.length === 0 ? (
				<div className="rounded-lg border border-border">
					<EmptyState
						icon={BellOff}
						title="暂未配置通知渠道"
						description="添加 Webhook、Telegram 机器人或邮件收件人，即可在检测完成后自动接收通知。"
						action={
							<Button variant="success" onClick={() => setDialogOpen(true)}>
								添加渠道
							</Button>
						}
					/>
				</div>
			) : (
				<div className="space-y-2">
					{channels.map((ch) => (
						<div
							key={ch.id}
							className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-3"
						>
							<Switch
								checked={ch.enabled}
								onCheckedChange={(v) => handleToggle(ch, v === true)}
								disabled={updateMut.isPending}
							/>
							<button
								type="button"
								onClick={() => {
									setEditing(ch);
									setDialogOpen(true);
								}}
								className="min-w-0 flex-1 text-left"
							>
								<span className="block truncate font-medium text-foreground text-sm hover:underline">
									{ch.name}
								</span>
								<span className="text-muted-foreground text-xs">
									{ch.on_check_complete ? "检测完成报告" : ""}
									{ch.platform_alerts?.length
										? ` · ${ch.platform_alerts.length} 项平台告警`
										: ""}
									{ch.unlock_cron ? " · 定时解锁报告" : ""}
								</span>
							</button>
							<Badge tone="info">
								{ch.type === "email"
									? "邮件"
									: ch.type === "telegram"
										? "Telegram"
										: ch.type === "webhook"
											? "Webhook"
											: ch.type}
							</Badge>
							<Button
								variant="outline"
								size="sm"
								loading={testMut.isPending && testMut.variables?.id === ch.id}
								onClick={() => handleTest(ch)}
							>
								<Send size={12} /> 测试
							</Button>
							<Button
								variant="ghost"
								size="sm"
								className="text-danger"
								onClick={() => setDeleting(ch)}
							>
								删除
							</Button>
						</div>
					))}
				</div>
			)}

			<NotifyChannelDialog
				open={dialogOpen}
				onOpenChange={setDialogOpen}
				editing={editing}
			/>
			<ConfirmDialog
				open={!!deleting}
				onOpenChange={(o) => !o && setDeleting(null)}
				title={`删除渠道“${deleting?.name ?? ""}”？`}
				description="删除后该渠道将立即停止接收所有通知，且无法恢复。"
				pending={deleteMut.isPending}
				onConfirm={handleDelete}
			/>
		</div>
	);
}
