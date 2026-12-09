import { createFileRoute } from "@tanstack/react-router";
import { FileCheck2, Info } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "@/lib/toast";
import {
	Field,
	FieldDescription,
	FieldLabel,
} from "@/components/layout-primitives";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/layout-primitives";
import { StatusBadge } from "@/components/layout-primitives";
import {
	Alert,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/client";
import { useGatewayConfig, useUpdateGatewayConfig } from "@/queries";

export const Route = createFileRoute("/settings/gateway")({
	component: GatewaySettingsPage,
});

function GatewaySettingsPage() {
	const cfgQuery = useGatewayConfig();
	const updateMut = useUpdateGatewayConfig();

	const [mihomoURL, setMihomoURL] = useState("");
	const [mihomoSecret, setMihomoSecret] = useState("");
	const [clearSecret, setClearSecret] = useState(false);
	const [autoRefresh, setAutoRefresh] = useState(true);
	const [providersCSV, setProvidersCSV] = useState("");
	const [claudeGuard, setClaudeGuard] = useState(true);
	const [claudeGroup, setClaudeGroup] = useState("Claude");
	const [resGroup, setResGroup] = useState("住宅IP");
	const [resNamesCSV, setResNamesCSV] = useState("");
	const [celerityURL, setCelerityURL] = useState("");
	const [retentionDays, setRetentionDays] = useState("14");

	useEffect(() => {
		const c = cfgQuery.data?.config;
		if (!c) return;
		setMihomoURL(c.mihomo_api_url);
		setMihomoSecret("");
		setClearSecret(false);
		setAutoRefresh(c.auto_refresh_after_check);
		setProvidersCSV(c.auto_refresh_providers.join(", "));
		setClaudeGuard(c.claude_guard_enabled);
		setClaudeGroup(c.claude_group_name);
		setResGroup(c.residential_group_name);
		setResNamesCSV(c.residential_proxy_names.join(", "));
		setCelerityURL(c.celerity_panel_url);
		setRetentionDays(String(c.traffic_retention_days));
	}, [cfgQuery.data]);

	if (cfgQuery.isLoading) {
		return <Skeleton className="h-64 w-full rounded-xl" />;
	}

	const splitCSV = (raw: string) =>
		raw
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);

	const handleSave = () => {
		updateMut.mutate(
			{
				mihomo_api_url: mihomoURL.trim(),
				mihomo_secret: mihomoSecret.trim(),
				clear_secret: clearSecret,
				auto_refresh_after_check: autoRefresh,
				auto_refresh_providers: splitCSV(providersCSV),
				claude_guard_enabled: claudeGuard,
				claude_group_name: claudeGroup.trim(),
				residential_group_name: resGroup.trim(),
				residential_proxy_names: splitCSV(resNamesCSV),
				celerity_panel_url: celerityURL.trim(),
				traffic_retention_days: Math.max(
					1,
					Number.parseInt(retentionDays, 10) || 14,
				),
			},
			{
				onSuccess: () => {
					setMihomoSecret("");
					setClearSecret(false);
					toast.success("Mihomo 网关与隔离设置已保存");
				},
				onError: (err) =>
					toast.error(isApiError(err) ? err.message : "保存失败"),
			},
		);
	};

	const cfg = cfgQuery.data?.config;

	return (
		<div className="space-y-5">
			<Alert variant={cfg?.config_editable ? "success" : "info"}>
				<AlertIcon>
					{cfg?.config_editable ? (
						<FileCheck2 className="size-4" />
					) : (
						<Info className="size-4" />
					)}
				</AlertIcon>
				<AlertContent>
					<AlertTitle>
						{cfg?.config_editable
							? "Mihomo 分流规则实时编辑已就绪"
							: "Mihomo 分流规则处于只读配置模式"}
					</AlertTitle>
					<AlertDescription>
						{cfg?.config_editable
							? `已可写挂载配置文件 ${cfg.config_path}，可在 Mihomo 控制台中新增、修改、删除与拖拽排序规则并自动热重载。`
							: "当前未挂载可写的 MIHOMO_CONFIG_PATH，仅支持零断流开关现有规则。"}
					</AlertDescription>
				</AlertContent>
			</Alert>

			<Panel
				title="Mihomo Controller 连接"
				description="用于实时切换策略组、实时编辑规则、自动刷新 proxy-providers 与 WebSocket 流量采集。"
			>
				<div className="space-y-4">
					<div className="flex items-center justify-between">
						<span className="text-xs text-muted-foreground">Secret 凭据状态</span>
						<StatusBadge
							tone={cfg?.has_secret ? "success" : "neutral"}
							label={cfg?.has_secret ? "已配置 Secret" : "未配置 Secret"}
						/>
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field>
							<FieldLabel>API URL</FieldLabel>
							<Input
								value={mihomoURL}
								onChange={(e) => setMihomoURL(e.target.value)}
								placeholder="http://host.docker.internal:9090"
							/>
						</Field>
						<Field>
							<FieldLabel>API Secret（留空表示保持原值）</FieldLabel>
							<Input
								type="password"
								value={mihomoSecret}
								onChange={(e) => setMihomoSecret(e.target.value)}
								placeholder="••••••••"
							/>
						</Field>
					</div>
					<label className="flex items-center gap-2 text-xs text-muted-foreground">
						<Checkbox
							checked={clearSecret}
							onCheckedChange={(v) => setClearSecret(Boolean(v))}
						/>
						清除已保存的 Secret
					</label>
				</div>
			</Panel>

			<Panel
				title="巡检后自动下发刷新"
				description="NodePlane 任一订阅巡检完成后自动刷新以下 Mihomo Proxy Providers。"
			>
				<div className="space-y-4">
					<div className="flex items-center justify-between">
						<span className="text-xs font-medium">启用自动刷新</span>
						<Switch checked={autoRefresh} onCheckedChange={setAutoRefresh} />
					</div>
					<Field>
						<FieldLabel>自动刷新的 Provider 名称（逗号分隔）</FieldLabel>
						<Input
							value={providersCSV}
							onChange={(e) => setProvidersCSV(e.target.value)}
							placeholder="Pool-Relay, Pool-AI, Pool-Fast, Pool-General, Rhzy"
						/>
						<FieldDescription>
							巡检任务结束后将通过 PubSub 自动触发以上订阅池测活更新。
						</FieldDescription>
					</Field>
				</div>
			</Panel>

			<Panel
				title="Claude 双向住宅隔离守卫"
				description="阻止 Claude 切换到非住宅节点，阻止其他业务组占用住宅节点，同时保护核心 Claude 分流规则。"
			>
				<div className="space-y-4">
					<div className="flex items-center justify-between">
						<span className="text-xs font-medium">启用双向住宅隔离守卫</span>
						<Switch checked={claudeGuard} onCheckedChange={setClaudeGuard} />
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field>
							<FieldLabel>Claude 策略组名称</FieldLabel>
							<Input
								value={claudeGroup}
								onChange={(e) => setClaudeGroup(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel>住宅出口组名称</FieldLabel>
							<Input
								value={resGroup}
								onChange={(e) => setResGroup(e.target.value)}
							/>
						</Field>
					</div>
					<Field>
						<FieldLabel>受保护的住宅节点/组名称（逗号分隔）</FieldLabel>
						<Input
							value={resNamesCSV}
							onChange={(e) => setResNamesCSV(e.target.value)}
						/>
					</Field>
				</div>
			</Panel>

			<Panel
				title="流量采集与关联平台"
				actions={
					<Button loading={updateMut.isPending} onClick={handleSave}>
						保存网关配置
					</Button>
				}
			>
				<div className="grid gap-3 sm:grid-cols-2">
					<Field>
						<FieldLabel>流量日志保留天数</FieldLabel>
						<Input
							type="number"
							min={1}
							max={365}
							value={retentionDays}
							onChange={(e) => setRetentionDays(e.target.value)}
						/>
					</Field>
					<Field>
						<FieldLabel>CELERITY Panel 快捷入口 URL</FieldLabel>
						<Input
							value={celerityURL}
							onChange={(e) => setCelerityURL(e.target.value)}
							placeholder="https://oversea.rhzy.ai"
						/>
					</Field>
				</div>
			</Panel>
		</div>
	);
}
