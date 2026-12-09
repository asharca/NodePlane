import { useEffect, useState } from "react";
import { toast } from "@/lib/toast";
import { CronPicker } from "@/components/cron-picker";
import { RulePlatformIcon } from "@/components/rule-icon";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { MEDIA_APPS } from "@/lib/checkOptions";
import { isApiError } from "@/lib/client";
import type { JSONValue, notify } from "@/lib/client.gen";
import { cn } from "@/lib/utils";
import { useCreateNotifyChannel, useUpdateNotifyChannel } from "@/queries";

// notify.Channel is the generated type name (not notify.NotifyChannel)
type NotifyChannel = notify.Channel;

const TYPES = [
	{ value: "webhook", label: "Webhook" },
	{ value: "telegram", label: "Telegram" },
	{ value: "email", label: "邮件 (SMTP)" },
] as const;

// Config JSON keys must match services/notify/senders.go:
// webhook {url, method, headers} · telegram {bot_token, chat_id} · email {to_email}
interface ConfigState {
	url: string;
	bot_token: string;
	chat_id: string;
	to_email: string;
}

const EMPTY_CONFIG: ConfigState = {
	url: "",
	bot_token: "",
	chat_id: "",
	to_email: "",
};

function configFromChannel(ch: NotifyChannel | null | undefined): ConfigState {
	if (!ch) return { ...EMPTY_CONFIG };
	const cfg = (ch.config ?? {}) as Record<string, unknown>;
	return {
		url: typeof cfg.url === "string" ? cfg.url : "",
		bot_token: typeof cfg.bot_token === "string" ? cfg.bot_token : "",
		chat_id: typeof cfg.chat_id === "string" ? cfg.chat_id : "",
		to_email: typeof cfg.to_email === "string" ? cfg.to_email : "",
	};
}

function buildConfig(type: string, c: ConfigState): Record<string, unknown> {
	switch (type) {
		case "webhook":
			return { url: c.url, method: "POST", headers: {} };
		case "telegram":
			return { bot_token: c.bot_token, chat_id: c.chat_id };
		case "email":
			return { to_email: c.to_email };
		default:
			return {};
	}
}

export function NotifyChannelDialog({
	open,
	onOpenChange,
	editing,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	editing?: NotifyChannel | null;
}) {
	const [name, setName] = useState("");
	const [type, setType] = useState<string>("webhook");
	const [config, setConfig] = useState<ConfigState>(EMPTY_CONFIG);
	const [onCheckComplete, setOnCheckComplete] = useState(true);
	const [unlockCron, setUnlockCron] = useState("");
	const [platformAlerts, setPlatformAlerts] = useState<string[]>([]);

	useEffect(() => {
		if (open) {
			setName(editing?.name ?? "");
			setType(editing?.type ?? "webhook");
			setConfig(configFromChannel(editing));
			setOnCheckComplete(editing?.on_check_complete ?? true);
			setUnlockCron(editing?.unlock_cron ?? "");
			setPlatformAlerts(editing?.platform_alerts ?? []);
		}
	}, [open, editing]);

	const createMut = useCreateNotifyChannel();
	const updateMut = useUpdateNotifyChannel();
	const pending = createMut.isPending || updateMut.isPending;

	const configValid =
		(type === "webhook" && config.url.startsWith("http")) ||
		(type === "telegram" && !!config.bot_token && !!config.chat_id) ||
		(type === "email" && config.to_email.includes("@"));

	function submit() {
		const common = {
			name,
			config: buildConfig(type, config) as JSONValue,
			on_check_complete: onCheckComplete,
			unlock_cron: unlockCron,
			platform_alerts: platformAlerts,
		};
		const onError = (e: unknown) =>
			toast.error(isApiError(e) ? e.message : "保存通知渠道失败");
		if (editing) {
			updateMut.mutate(
				{
					id: editing.id,
					params: { ...common, enabled: editing.enabled },
				},
				{
					onSuccess: () => {
						toast.success("通知渠道已更新");
						onOpenChange(false);
					},
					onError,
				},
			);
		} else {
			createMut.mutate(
				{ ...common, type },
				{
					onSuccess: () => {
						toast.success("通知渠道已创建");
						onOpenChange(false);
					},
					onError,
				},
			);
		}
	}

	const togglePlatform = (app: string) =>
		setPlatformAlerts((prev) =>
			prev.includes(app) ? prev.filter((a) => a !== app) : [...prev, app],
		);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogTitle>{editing ? "编辑通知渠道" : "添加通知渠道"}</DialogTitle>
				<DialogDescription>
					配置检测报告与告警消息的推送目标及触发条件。
				</DialogDescription>

				<div className="mt-4 space-y-4">
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="space-y-1.5">
							<Label className="text-xs">名称</Label>
							<Input
								value={name}
								placeholder="例如：运维告警群"
								onChange={(e) => setName(e.target.value)}
							/>
						</div>
						<div className="space-y-1.5">
							<Label className="text-xs">渠道类型</Label>
							<Select
								value={type}
								onValueChange={(v) => v && setType(v)}
								disabled={!!editing}
							>
								<SelectTrigger className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{TYPES.map((t) => (
										<SelectItem key={t.value} value={t.value}>
											{t.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					</div>

					{type === "webhook" ? (
						<div className="space-y-1.5">
							<Label className="text-xs">Webhook URL</Label>
							<Input
								value={config.url}
								className="font-mono"
								placeholder="https://…"
								onChange={(e) => setConfig({ ...config, url: e.target.value })}
							/>
						</div>
					) : null}
					{type === "telegram" ? (
						<div className="grid gap-3 sm:grid-cols-2">
							<div className="space-y-1.5">
								<Label className="text-xs">Bot Token</Label>
								<Input
									value={config.bot_token}
									className="font-mono"
									onChange={(e) =>
										setConfig({ ...config, bot_token: e.target.value })
									}
								/>
							</div>
							<div className="space-y-1.5">
								<Label className="text-xs">Chat ID</Label>
								<Input
									value={config.chat_id}
									className="font-mono"
									onChange={(e) =>
										setConfig({ ...config, chat_id: e.target.value })
									}
								/>
							</div>
						</div>
					) : null}
					{type === "email" ? (
						<div className="space-y-1.5">
							<Label className="text-xs">收件人邮箱</Label>
							<Input
								value={config.to_email}
								placeholder="a@example.com, b@example.com"
								onChange={(e) =>
									setConfig({ ...config, to_email: e.target.value })
								}
							/>
							<p className="text-muted-foreground text-xs">
								SMTP 服务器请在「系统设置 → 常规设置」中配置。
							</p>
						</div>
					) : null}

					<label className="flex cursor-pointer items-center gap-2 text-sm">
						<Checkbox
							checked={onCheckComplete}
							onCheckedChange={(v) => setOnCheckComplete(v === true)}
						/>
						节点检测完成时发送通知
					</label>

					<div className="space-y-1.5">
						<Label className="text-xs">
							平台失效告警{" "}
							<span className="text-muted-foreground">
								（当某平台无任何可用解锁节点时告警）
							</span>
						</Label>
						<div className="flex flex-wrap gap-1.5">
							{MEDIA_APPS.map((app) => {
								const active = platformAlerts.includes(app);
								return (
									<button
										key={app}
										type="button"
										aria-pressed={active}
										onClick={() => togglePlatform(app)}
										className={cn(
											"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
											active
												? "border-info-line bg-info-muted text-info"
												: "border-border text-muted-foreground hover:bg-secondary",
										)}
									>
										<RulePlatformIcon platformKey={app} size={12} showLabel />
									</button>
								);
							})}
						</div>
					</div>

					<div className="space-y-1.5">
						<Label className="text-xs">
							定时解锁摘要报告{" "}
							<span className="text-muted-foreground">（可选）</span>
						</Label>
						<CronPicker
							value={unlockCron}
							onChange={setUnlockCron}
							allowDisable
						/>
					</div>
				</div>

				<DialogFooter>
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						取消
					</Button>
					<Button
						variant="success"
						loading={pending}
						disabled={!name || !configValid}
						onClick={submit}
					>
						{editing ? "保存" : "创建"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
