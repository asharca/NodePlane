import { useEffect, useMemo, useState } from "react";
import { CheckOptionsFields } from "@/components/check-options-fields";
import { CronPicker } from "@/components/cron-picker";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	type CheckFormOptions,
	DEFAULT_CHECK_OPTIONS,
	reconcileMediaApps,
} from "@/lib/checkOptions";
import { isApiError } from "@/lib/client";
import type { scheduler, subscription } from "@/lib/client.gen";
import { describeCron, nextRun } from "@/lib/cron";
import { toast } from "@/lib/toast";
import { useCreateScheduledJob, useRules } from "@/queries";

type ScheduledJob = scheduler.ScheduledJob;
type Subscription = subscription.Subscription;

const PRESETS = [
	{ label: "每 6 小时", expr: "0 */6 * * *" },
	{ label: "每 12 小时", expr: "0 */12 * * *" },
	{ label: "每天 04:00", expr: "0 4 * * *" },
] as const;

// Create + edit share this dialog. scheduler.Create upserts on
// subscription_id, so "edit" is just Create with the same subscription.
export function ScheduleDialog({
	open,
	onOpenChange,
	subs,
	editing,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	subs: Subscription[];
	editing?: ScheduledJob | null;
}) {
	const [subId, setSubId] = useState("");
	const [cron, setCron] = useState("0 */6 * * *");
	const [opts, setOpts] = useState<CheckFormOptions>(DEFAULT_CHECK_OPTIONS);
	const { data: rulesData } = useRules();
	const availablePlatforms = useMemo(
		() => (rulesData?.rules ?? []).filter((r) => r.enabled).map((r) => r.key),
		[rulesData],
	);

	useEffect(() => {
		if (open) {
			setSubId(editing?.subscription_id ?? "");
			setCron(editing?.cron_expr ?? "0 */6 * * *");
			setOpts({
				...DEFAULT_CHECK_OPTIONS,
				speed_test: editing?.speed_test ?? true,
				upload_speed_test: editing?.upload_speed_test ?? false,
				media_apps: editing?.media_apps
					? reconcileMediaApps(editing.media_apps, availablePlatforms)
					: availablePlatforms.length > 0
						? availablePlatforms
						: [...DEFAULT_CHECK_OPTIONS.media_apps],
				debug: editing?.debug ?? false,
			});
		}
	}, [open, editing, availablePlatforms]);

	const createMut = useCreateScheduledJob();
	const next = nextRun(cron);

	function submit() {
		createMut.mutate(
			{
				subscription_id: subId,
				cron_expr: cron,
				options: {
					speed_test: opts.speed_test,
					upload_speed_test: opts.upload_speed_test,
					media_apps: opts.media_apps,
					debug: opts.debug,
				},
			},
			{
				onSuccess: () => {
					toast.success(editing ? "定时任务已更新" : "定时任务已创建");
					onOpenChange(false);
				},
				onError: (e) =>
					toast.error(isApiError(e) ? e.message : "保存定时任务失败"),
			},
		);
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogTitle>{editing ? "编辑定时任务" : "新建定时任务"}</DialogTitle>
				<DialogDescription>
					按设定的 Cron 周期自动对指定节点分组发起检测。
				</DialogDescription>

				<div className="mt-4 space-y-4">
					<div className="space-y-1.5">
						<Label className="text-xs">节点分组</Label>
						<Select
							value={subId}
							onValueChange={(v) => v && setSubId(v)}
							disabled={!!editing}
						>
							<SelectTrigger aria-label="节点分组" className="w-full">
								<SelectValue placeholder="选择一个节点分组…" />
							</SelectTrigger>
							<SelectContent>
								{subs
									.filter((s) => s.kind !== "node")
									.map((s) => (
										<SelectItem key={s.id} value={s.id}>
											{s.name || s.url}
										</SelectItem>
									))}
							</SelectContent>
						</Select>
					</div>

					<div className="space-y-1.5">
						<Label className="text-xs">执行周期</Label>
						<div className="flex flex-wrap gap-1.5">
							{PRESETS.map((p) => (
								<button
									key={p.expr}
									type="button"
									aria-pressed={cron === p.expr}
									onClick={() => setCron(p.expr)}
									className={
										cron === p.expr
											? "rounded-lg border border-info-line bg-info-muted px-2.5 py-1 font-medium text-info text-xs transition-colors"
											: "rounded-lg border border-border px-2.5 py-1 text-muted-foreground text-xs transition-colors hover:bg-secondary"
									}
								>
									{p.label}
								</button>
							))}
						</div>
						<CronPicker value={cron} onChange={setCron} hideDescription />
						<p className="text-muted-foreground text-xs">
							{describeCron(cron)}
							{next ? (
								<>
									{" · 下次运行："}
									<span className="tabular-nums">
										{next.toLocaleString("zh-CN")}
									</span>
								</>
							) : (
								<span className="text-danger"> · Cron 表达式无效</span>
							)}
						</p>
					</div>

					<CheckOptionsFields
						value={opts}
						onChange={setOpts}
						availablePlatforms={availablePlatforms}
					/>
				</div>

				<DialogFooter>
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						取消
					</Button>
					<Button
						variant="default"
						loading={createMut.isPending}
						disabled={!subId || !next}
						onClick={submit}
					>
						{editing ? "保存" : "创建"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
