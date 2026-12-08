import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

	return (
		<div className="space-y-5">
			<section className="rounded-lg border border-border bg-card p-4 md:p-5 space-y-4">
				<div className="flex items-center justify-between">
					<div>
						<h2 className="font-semibold text-sm">Mihomo Controller 连接</h2>
						<p className="text-xs text-muted-foreground">
							用于实时切换策略组、自动刷新 proxy-providers 与 WebSocket 流量采集。
						</p>
					</div>
					<Badge tone={cfgQuery.data?.config.has_secret ? "success" : "neutral"}>
						{cfgQuery.data?.config.has_secret ? "已配置 Secret" : "未配置 Secret"}
					</Badge>
				</div>
				<div className="grid gap-3 sm:grid-cols-2">
					<div className="space-y-1.5">
						<Label>API URL</Label>
						<Input
							value={mihomoURL}
							onChange={(e) => setMihomoURL(e.target.value)}
							placeholder="http://host.docker.internal:9090"
						/>
					</div>
					<div className="space-y-1.5">
						<Label>API Secret（留空表示保持原值）</Label>
						<Input
							type="password"
							value={mihomoSecret}
							onChange={(e) => setMihomoSecret(e.target.value)}
							placeholder="••••••••"
						/>
					</div>
				</div>
				<label className="flex items-center gap-2 text-xs text-muted-foreground">
					<Checkbox
						checked={clearSecret}
						onCheckedChange={(v) => setClearSecret(Boolean(v))}
					/>
					清除已保存的 Secret
				</label>
			</section>

			<section className="rounded-lg border border-border bg-card p-4 md:p-5 space-y-4">
				<div className="flex items-center justify-between">
					<div>
						<h2 className="font-semibold text-sm">巡检后自动下发刷新</h2>
						<p className="text-xs text-muted-foreground">
							NodePlane 任一订阅巡检完成后自动刷新以下 Mihomo Proxy Providers。
						</p>
					</div>
					<Switch checked={autoRefresh} onCheckedChange={setAutoRefresh} />
				</div>
				<div className="space-y-1.5">
					<Label>自动刷新的 Provider 名称（逗号分隔）</Label>
					<Input
						value={providersCSV}
						onChange={(e) => setProvidersCSV(e.target.value)}
						placeholder="Pool-Relay, Pool-AI, Pool-Fast, Pool-General, Rhzy"
					/>
				</div>
			</section>

			<section className="rounded-lg border border-border bg-card p-4 md:p-5 space-y-4">
				<div className="flex items-center justify-between">
					<div>
						<h2 className="font-semibold text-sm">Claude 双向住宅隔离守卫</h2>
						<p className="text-xs text-muted-foreground">
							阻止 Claude 切换到非住宅节点，同时阻止其他业务组占用住宅节点。
						</p>
					</div>
					<Switch checked={claudeGuard} onCheckedChange={setClaudeGuard} />
				</div>
				<div className="grid gap-3 sm:grid-cols-2">
					<div className="space-y-1.5">
						<Label>Claude 策略组名称</Label>
						<Input
							value={claudeGroup}
							onChange={(e) => setClaudeGroup(e.target.value)}
						/>
					</div>
					<div className="space-y-1.5">
						<Label>住宅出口组名称</Label>
						<Input
							value={resGroup}
							onChange={(e) => setResGroup(e.target.value)}
						/>
					</div>
				</div>
				<div className="space-y-1.5">
					<Label>受保护的住宅节点/组名称（逗号分隔）</Label>
					<Input
						value={resNamesCSV}
						onChange={(e) => setResNamesCSV(e.target.value)}
					/>
				</div>
			</section>

			<section className="rounded-lg border border-border bg-card p-4 md:p-5 space-y-4">
				<h2 className="font-semibold text-sm">流量采集与关联平台</h2>
				<div className="grid gap-3 sm:grid-cols-2">
					<div className="space-y-1.5">
						<Label>流量日志保留天数</Label>
						<Input
							type="number"
							min={1}
							max={365}
							value={retentionDays}
							onChange={(e) => setRetentionDays(e.target.value)}
						/>
					</div>
					<div className="space-y-1.5">
						<Label>CELERITY Panel 快捷入口 URL</Label>
						<Input
							value={celerityURL}
							onChange={(e) => setCelerityURL(e.target.value)}
							placeholder="https://oversea.rhzy.ai"
						/>
					</div>
				</div>
			</section>

			<div className="flex justify-end">
				<Button loading={updateMut.isPending} onClick={handleSave}>
					保存网关配置
				</Button>
			</div>
		</div>
	);
}
