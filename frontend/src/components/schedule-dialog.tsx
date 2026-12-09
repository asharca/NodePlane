import { useEffect, useMemo, useState } from "react";
import { toast } from "@/lib/toast";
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
import { useCreateScheduledJob, useRules } from "@/queries";

type ScheduledJob = scheduler.ScheduledJob;
type Subscription = subscription.Subscription;

const PRESETS = [
	{ label: "Every 6h", expr: "0 */6 * * *" },
	{ label: "Every 12h", expr: "0 */12 * * *" },
	{ label: "Daily 4:00", expr: "0 4 * * *" },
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
					toast.success(editing ? "Schedule updated" : "Schedule created");
					onOpenChange(false);
				},
				onError: (e) =>
					toast.error(isApiError(e) ? e.message : "Failed to save schedule"),
			},
		);
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogTitle>{editing ? "Edit schedule" : "New schedule"}</DialogTitle>
				<DialogDescription>
					Run automatic checks for a node group on a cron schedule.
				</DialogDescription>

				<div className="mt-4 space-y-4">
					<div className="space-y-1.5">
						<Label className="text-xs">Node group</Label>
						<Select
							value={subId}
							onValueChange={(v) => v && setSubId(v)}
							disabled={!!editing}
						>
							<SelectTrigger aria-label="Node group" className="w-full">
								<SelectValue placeholder="Choose a node group…" />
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
						<Label className="text-xs">Schedule</Label>
						<div className="flex flex-wrap gap-1.5">
							{PRESETS.map((p) => (
								<button
									key={p.expr}
									type="button"
									aria-pressed={cron === p.expr}
									onClick={() => setCron(p.expr)}
									className={
										cron === p.expr
											? "rounded-full border border-info-line bg-info-muted px-3 py-1 font-medium text-info text-xs"
											: "rounded-full border border-border px-3 py-1 text-muted-foreground text-xs hover:bg-secondary"
									}
								>
									{p.label}
								</button>
							))}
						</div>
						<CronPicker value={cron} onChange={setCron} />
						<p className="text-muted-foreground text-xs">
							{describeCron(cron)}
							{next ? (
								<>
									{" · next: "}
									<span className="tabular-nums">{next.toLocaleString()}</span>
								</>
							) : (
								<span className="text-danger"> · invalid expression</span>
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
						Cancel
					</Button>
					<Button
						variant="success"
						loading={createMut.isPending}
						disabled={!subId || !next}
						onClick={submit}
					>
						{editing ? "Save" : "Create"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
