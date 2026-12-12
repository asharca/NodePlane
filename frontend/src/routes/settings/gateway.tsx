import { createFileRoute } from "@tanstack/react-router";
import { FileCheck2, Info } from "lucide-react";
import { useEffect, useState } from "react";
import {
	Field,
	FieldDescription,
	FieldLabel,
	Panel,
	StatusBadge,
} from "@/components/layout-primitives";
import {
	Alert,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import { RequestError } from "@/components/request-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { UnsavedChangesBar } from "@/components/ui/unsaved-bar";
import { isApiError } from "@/lib/client";
import { toast } from "@/lib/toast";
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
	const [retentionUnlimited, setRetentionUnlimited] = useState(true);
	const [retentionDays, setRetentionDays] = useState("30");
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
		setRetentionUnlimited(c.traffic_retention_days === 0);
		setRetentionDays(
			c.traffic_retention_days > 0 ? String(c.traffic_retention_days) : "30",
		);
	}, [cfgQuery.data]);
	if (cfgQuery.isLoading) {
		return <Skeleton className="h-64 w-full rounded-xl" />;
	}

	if (cfgQuery.isError && !cfgQuery.data) {
		return (
			<RequestError
				compact
				title="网关配置加载失败"
				onRetry={() => void cfgQuery.refetch()}
				retrying={cfgQuery.isFetching}
			/>
		);
	}

	const cfg = cfgQuery.data?.config;

	const resetToSaved = () => {
		if (!cfg) return;
		setMihomoURL(cfg.mihomo_api_url);
		setMihomoSecret("");
		setClearSecret(false);
		setAutoRefresh(cfg.auto_refresh_after_check);
		setProvidersCSV(cfg.auto_refresh_providers.join(", "));
		setClaudeGuard(cfg.claude_guard_enabled);
		setClaudeGroup(cfg.claude_group_name);
		setResGroup(cfg.residential_group_name);
		setResNamesCSV(cfg.residential_proxy_names.join(", "));
		setRetentionUnlimited(cfg.traffic_retention_days === 0);
		setRetentionDays(
			cfg.traffic_retention_days > 0
				? String(cfg.traffic_retention_days)
				: "30",
		);
	};
	const isDirty = Boolean(
		cfg &&
			(mihomoURL !== cfg.mihomo_api_url ||
				Boolean(mihomoSecret.trim()) ||
				clearSecret ||
				autoRefresh !== cfg.auto_refresh_after_check ||
				providersCSV !== cfg.auto_refresh_providers.join(", ") ||
				claudeGuard !== cfg.claude_guard_enabled ||
				claudeGroup !== cfg.claude_group_name ||
				resGroup !== cfg.residential_group_name ||
				resNamesCSV !== cfg.residential_proxy_names.join(", ") ||
				(retentionUnlimited
					? cfg.traffic_retention_days !== 0
					: cfg.traffic_retention_days === 0 ||
						retentionDays !== String(cfg.traffic_retention_days))),
	);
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
				celerity_panel_url: "",
				traffic_retention_days: retentionUnlimited
					? 0
					: Math.max(1, Number.parseInt(retentionDays, 10) || 30),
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

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				handleSave();
			}}
			className="space-y-5"
		>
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
						<span className="text-muted-foreground text-xs">
							Secret 凭据状态
						</span>
						<StatusBadge
							tone={cfg?.has_secret ? "success" : "neutral"}
							label={cfg?.has_secret ? "已配置 Secret" : "未配置 Secret"}
						/>
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field>
							<FieldLabel htmlFor="gw-mihomo-url">API URL</FieldLabel>
							<Input
								id="gw-mihomo-url"
								name="mihomo_api_url"
								className="font-mono text-xs"
								value={mihomoURL}
								onChange={(e) => setMihomoURL(e.target.value)}
								placeholder="http://host.docker.internal:9090"
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="gw-mihomo-secret">
								API Secret（留空表示保持原值）
							</FieldLabel>
							<Input
								id="gw-mihomo-secret"
								name="mihomo_secret"
								type="password"
								autoComplete="new-password"
								value={mihomoSecret}
								onChange={(e) => setMihomoSecret(e.target.value)}
								placeholder="••••••••"
							/>
						</Field>
					</div>
					<Checkbox
						checked={clearSecret}
						onCheckedChange={(v) => setClearSecret(Boolean(v))}
						label="清除已保存的 Secret"
						className="text-muted-foreground text-xs"
					/>
				</div>
			</Panel>

			<Panel
				title="巡检后自动下发刷新"
				description="NodePlane 任一订阅巡检完成后自动刷新以下 Mihomo Proxy Providers。"
			>
				<div className="space-y-4">
					<div className="flex items-center justify-between">
						<span className="font-medium text-xs">启用自动刷新</span>
						<Switch checked={autoRefresh} onCheckedChange={setAutoRefresh} />
					</div>
					<Field>
						<FieldLabel htmlFor="gw-providers-csv">
							自动刷新的 Provider 名称（逗号分隔）
						</FieldLabel>
						<Input
							id="gw-providers-csv"
							name="auto_refresh_providers"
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
						<span className="font-medium text-xs">启用双向住宅隔离守卫</span>
						<Switch checked={claudeGuard} onCheckedChange={setClaudeGuard} />
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field>
							<FieldLabel htmlFor="gw-claude-group">
								Claude 策略组名称
							</FieldLabel>
							<Input
								id="gw-claude-group"
								name="claude_group_name"
								value={claudeGroup}
								onChange={(e) => setClaudeGroup(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="gw-res-group">住宅出口组名称</FieldLabel>
							<Input
								id="gw-res-group"
								name="residential_group_name"
								value={resGroup}
								onChange={(e) => setResGroup(e.target.value)}
							/>
						</Field>
					</div>
					<Field>
						<FieldLabel htmlFor="gw-res-names">
							受保护的住宅节点/组名称（逗号分隔）
						</FieldLabel>
						<Input
							id="gw-res-names"
							name="residential_proxy_names"
							value={resNamesCSV}
							onChange={(e) => setResNamesCSV(e.target.value)}
						/>
					</Field>
				</div>
			</Panel>

			<Panel title="流量采集与数据保留">
				<div className="space-y-4">
					<div className="flex items-center justify-between gap-4">
						<div>
							<FieldLabel>无限期永久保存</FieldLabel>
							<FieldDescription>
								开启后不自动清理历史流量记录，可随时按任意时间范围回溯查询。
							</FieldDescription>
						</div>
						<Switch
							checked={retentionUnlimited}
							onCheckedChange={setRetentionUnlimited}
						/>
					</div>
					{!retentionUnlimited && (
						<Field>
							<FieldLabel htmlFor="gw-retention-days">
								流量日志保留天数
							</FieldLabel>
							<Input
								id="gw-retention-days"
								name="traffic_retention_days"
								type="number"
								min={1}
								max={3650}
								value={retentionDays}
								onChange={(e) => setRetentionDays(e.target.value)}
							/>
							<FieldDescription>
								超过保留天数的分钟级流量统计将在后台每小时自动清理。
							</FieldDescription>
						</Field>
					)}
				</div>
			</Panel>
			<UnsavedChangesBar
				dirty={isDirty}
				saving={updateMut.isPending}
				saveLabel="保存网关配置"
				submitButton
				onReset={resetToSaved}
			/>

			{!isDirty && (
				<div className="flex justify-end">
					<Button
						type="submit"
						loading={updateMut.isPending}
						disabled={!isDirty}
					>
						保存网关配置
					</Button>
				</div>
			)}
		</form>
	);
}
