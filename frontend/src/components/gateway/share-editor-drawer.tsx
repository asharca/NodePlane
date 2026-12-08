import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	Field,
	FieldDescription,
	FieldLabel,
} from "@/components/asharca/field";
import { IconButton } from "@/components/asharca/icon-button";
import { Select } from "@/components/asharca/select";
import { Drawer } from "@/components/motion/drawer";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/client";
import type { gateway, subscription } from "@/lib/client.gen";
import { useCreateUserShare, useUpdateUserShare } from "@/queries";

const NONE_SENTINEL = "__none__";

const RELAY_MODE_OPTIONS = [
	{ value: "relay", label: "强制经遵义中转（默认 · 可统计流量）" },
	{ value: "direct", label: "直连海外节点（不经遵义）" },
];

const BOUND_SOURCE_OPTIONS = [
	{ value: NONE_SENTINEL, label: "不绑定远程账号" },
	{ value: "hysteria2", label: "Hysteria2 (10.0.10.2)" },
	{ value: "s-ui", label: "s-ui (10.0.10.4)" },
];

function parseCSV(raw: string): string[] {
	return raw
		.split(/[,\s]+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

export function ShareEditorDrawer({
	open,
	onOpenChange,
	share,
	relays,
	subscriptions,
	proxyAccounts,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	share: gateway.UserShareItem | null;
	relays: gateway.RelayEntryItem[];
	subscriptions: subscription.Subscription[];
	proxyAccounts: gateway.ProxyAccountItem[];
}) {
	const isEdit = Boolean(share);
	const [name, setName] = useState(share?.name ?? "");
	const [enabled, setEnabled] = useState(share?.enabled ?? true);
	const [expiresAt, setExpiresAt] = useState(
		share?.expires_at ? share.expires_at.slice(0, 10) : "",
	);
	const [relayMode, setRelayMode] = useState(share?.relay_mode || "relay");
	const [relayEntryIDs, setRelayEntryIDs] = useState<string[]>(
		share?.relay_entry_ids ?? [],
	);
	const [relayAuthOverride, setRelayAuthOverride] = useState("");
	const [clearAuthOverride, setClearAuthOverride] = useState(false);
	const [boundSource, setBoundSource] = useState(
		share?.bound_proxy_source || "",
	);
	const [boundAccount, setBoundAccount] = useState(
		share?.bound_proxy_account ?? "",
	);
	const [includeSubs, setIncludeSubs] = useState<string[]>(
		share?.include_subs ?? [],
	);
	const [countries, setCountries] = useState(
		(share?.countries ?? []).join(", "),
	);
	const [platforms, setPlatforms] = useState(
		(share?.platforms ?? []).join(", "),
	);
	const [minSpeed, setMinSpeed] = useState(String(share?.min_speed_kbps ?? 0));
	const [maxLatency, setMaxLatency] = useState(
		String(share?.max_latency_ms ?? 0),
	);
	const [topN, setTopN] = useState(String(share?.top_n ?? 0));
	const [excludeName, setExcludeName] = useState(share?.exclude_name ?? "");
	const [routeLANViaRelay, setRouteLANViaRelay] = useState(
		share?.route_lan_via_relay ?? false,
	);
	const [remark, setRemark] = useState(share?.remark ?? "");

	const createMut = useCreateUserShare();
	const updateMut = useUpdateUserShare();
	const isPending = createMut.isPending || updateMut.isPending;

	useEffect(() => {
		if (!open) return;
		setName(share?.name ?? "");
		setEnabled(share?.enabled ?? true);
		setExpiresAt(share?.expires_at ? share.expires_at.slice(0, 10) : "");
		setRelayMode(share?.relay_mode || "relay");
		setRelayEntryIDs(share?.relay_entry_ids ?? []);
		setRelayAuthOverride("");
		setClearAuthOverride(false);
		setBoundSource(share?.bound_proxy_source || "");
		setBoundAccount(share?.bound_proxy_account ?? "");
		setIncludeSubs(share?.include_subs ?? []);
		setCountries((share?.countries ?? []).join(", "));
		setPlatforms((share?.platforms ?? []).join(", "));
		setMinSpeed(String(share?.min_speed_kbps ?? 0));
		setMaxLatency(String(share?.max_latency_ms ?? 0));
		setTopN(String(share?.top_n ?? 0));
		setExcludeName(share?.exclude_name ?? "");
		setRouteLANViaRelay(share?.route_lan_via_relay ?? false);
		setRemark(share?.remark ?? "");
	}, [open, share]);

	const toggleRelayID = (id: string, checked: boolean) => {
		setRelayEntryIDs((prev) =>
			checked
				? prev.includes(id)
					? prev
					: [...prev, id]
				: prev.filter((x) => x !== id),
		);
	};

	const toggleSubName = (subName: string, checked: boolean) => {
		setIncludeSubs((prev) =>
			checked
				? prev.includes(subName)
					? prev
					: [...prev, subName]
				: prev.filter((x) => x !== subName),
		);
	};

	const matchingAccounts = proxyAccounts.filter(
		(a) => !boundSource || a.source === boundSource,
	);

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		const basePayload = {
			name: name.trim(),
			enabled,
			expires_at: expiresAt.trim(),
			relay_mode: relayMode || "relay",
			relay_entry_ids: relayEntryIDs,
			bound_proxy_source: boundSource.trim(),
			bound_proxy_account: boundAccount.trim(),
			include_subs: includeSubs,
			exclude_subs: share?.exclude_subs ?? [],
			countries: parseCSV(countries).map((c) => c.toUpperCase()),
			platforms: parseCSV(platforms).map((p) => p.toLowerCase()),
			min_speed_kbps: Math.max(0, Number.parseInt(minSpeed || "0", 10) || 0),
			max_latency_ms: Math.max(0, Number.parseInt(maxLatency || "0", 10) || 0),
			top_n: Math.max(0, Number.parseInt(topN || "0", 10) || 0),
			exclude_name: excludeName.trim(),
			route_lan_via_relay: routeLANViaRelay,
			remark: remark.trim(),
		};

		if (share) {
			updateMut.mutate(
				{
					id: share.id,
					params: {
						...basePayload,
						relay_auth_override: relayAuthOverride.trim(),
						clear_relay_auth_override: clearAuthOverride,
					},
				},
				{
					onSuccess: () => {
						toast.success(`已更新订阅分享「${basePayload.name}」`);
						onOpenChange(false);
					},
					onError: (err) => {
						toast.error(isApiError(err) ? err.message : "保存用户分享失败");
					},
				},
			);
			return;
		}

		createMut.mutate(
			{
				...basePayload,
				relay_auth_override: relayAuthOverride.trim(),
			},
			{
				onSuccess: () => {
					toast.success(`已创建订阅分享「${basePayload.name}」`);
					onOpenChange(false);
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "创建用户分享失败");
				},
			},
		);
	};

	return (
		<Drawer
			open={open}
			onOpenChange={onOpenChange}
			ariaLabel={isEdit ? "编辑用户分享订阅" : "新建用户分享订阅"}
			className="w-[520px] max-w-[95vw]"
		>
			<div className="flex items-center justify-between border-b border-border px-5 py-4">
				<div>
					<h2 className="text-base font-semibold">
						{isEdit ? "编辑用户托管订阅" : "新建用户托管订阅"}
					</h2>
					<p className="mt-0.5 text-xs text-muted-foreground">
						下发完整 Mihomo 配置（含节点自由选择、AI/流媒体分流与中转前置）
					</p>
				</div>
				<IconButton
					label="关闭"
					icon={<X className="size-4" />}
					onClick={() => onOpenChange(false)}
				/>
			</div>

			<form
				onSubmit={handleSubmit}
				className="flex flex-1 flex-col gap-4 overflow-y-auto p-5"
			>
				<div className="grid grid-cols-[1fr_150px] gap-3">
					<Field>
						<FieldLabel htmlFor="share-name">用户 / 分享名称</FieldLabel>
						<Input
							id="share-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder="例如：张三手机、研发部测试机"
							required
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor="share-expires">过期日期（可选）</FieldLabel>
						<Input
							id="share-expires"
							type="date"
							value={expiresAt}
							onChange={(e) => setExpiresAt(e.target.value)}
						/>
					</Field>
				</div>

				<Select
					label="流量路径模式"
					value={relayMode}
					onValueChange={(v) => {
						if (!v) return;
						setRelayMode(v);
					}}
					items={RELAY_MODE_OPTIONS}
				/>

				{relayMode === "relay" && (
					<div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-3.5">
						<div className="space-y-1.5">
							<p className="text-xs font-medium">指定遵义中转入口</p>
							<p className="text-[11px] text-muted-foreground">
								不勾选时默认下发全部已启用入口，并在客户端生成「🔁
								遵义中转 / 自动故转」分组
							</p>
							{relays.length === 0 ? (
								<p className="text-xs text-amber-500">
									当前暂无中转入口，请先添加并启用至少一个中转入口。
								</p>
							) : (
								<div className="grid grid-cols-1 gap-1.5 pt-1">
									{relays.map((r) => (
										<label
											key={r.id}
											className="flex items-center justify-between rounded-lg border border-border/60 bg-background px-2.5 py-1.5 text-xs"
										>
											<span className="flex items-center gap-2">
												<Checkbox
													checked={relayEntryIDs.includes(r.id)}
													onCheckedChange={(v) => toggleRelayID(r.id, Boolean(v))}
												/>
												<span className="font-medium">{r.name}</span>
												<span className="font-mono text-[11px] text-muted-foreground">
													{r.protocol} · {r.server}:{r.port}
												</span>
											</span>
											{!r.enabled && (
												<span className="text-[10px] text-muted-foreground">
													已停用
												</span>
											)}
										</label>
									))}
								</div>
							)}
						</div>

						<Field>
							<FieldLabel htmlFor="share-auth-override">
								用户专属中转认证凭据（可选）
							</FieldLabel>
							<Input
								id="share-auth-override"
								type="password"
								value={relayAuthOverride}
								onChange={(e) => setRelayAuthOverride(e.target.value)}
								placeholder={
									share?.has_relay_auth_override
										? "已设置专属凭据，留空保留原值"
										: "例如 Hysteria2 独立 user:pass（留空则用入口默认凭据）"
								}
								disabled={clearAuthOverride}
							/>
							{share?.has_relay_auth_override && (
								<label className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
									<Checkbox
										checked={clearAuthOverride}
										onCheckedChange={(v) => setClearAuthOverride(Boolean(v))}
									/>
									清除专属中转凭据并回退为入口默认凭据
								</label>
							)}
						</Field>

						<div className="flex items-center justify-between text-xs">
							<div>
								<p className="font-medium">允许经过中转访问公司内网网段</p>
								<p className="text-[11px] text-muted-foreground">
									为客户端添加 10.0.0.0/8 与贵阳内网网段走中转规则
								</p>
							</div>
							<Switch
								checked={routeLANViaRelay}
								onCheckedChange={(v) => setRouteLANViaRelay(Boolean(v))}
							/>
						</div>
					</div>
				)}

				<div className="grid grid-cols-2 gap-3">
					<Select
						label="关联统计来源"
						value={boundSource || NONE_SENTINEL}
						onValueChange={(v) => {
							if (!v) return;
							setBoundSource(v === NONE_SENTINEL ? "" : v);
						}}
						items={BOUND_SOURCE_OPTIONS}
					/>
					<Field>
						<FieldLabel htmlFor="share-bound-account">
							关联代理账号名
						</FieldLabel>
						<Input
							id="share-bound-account"
							list="share-bound-accounts-list"
							value={boundAccount}
							onChange={(e) => setBoundAccount(e.target.value)}
							placeholder="例如 common / dusong"
						/>
						<datalist id="share-bound-accounts-list">
							{matchingAccounts.map((a) => (
								<option
									key={`${a.source}:${a.instance}:${a.account}`}
									value={a.account}
								>
									{a.source} · {a.instance}
								</option>
							))}
						</datalist>
						<FieldDescription>
							绑定后在列表及订阅头部返回该账号实时用量
						</FieldDescription>
					</Field>
				</div>

				<div className="space-y-3 rounded-xl border border-border/70 p-3.5">
					<p className="text-xs font-medium">海外节点筛选范围</p>
					{subscriptions.length > 0 && (
						<div className="space-y-1.5">
							<p className="text-[11px] text-muted-foreground">
								指定包含的上游订阅（全不选表示从所有已测活订阅聚合）：
							</p>
							<div className="flex flex-wrap gap-2">
								{subscriptions.map((sub) => (
									<label
										key={sub.id}
										className="flex items-center gap-1.5 rounded-md border border-border/60 px-2 py-1 text-xs"
									>
										<Checkbox
											checked={includeSubs.includes(sub.name)}
											onCheckedChange={(v) =>
												toggleSubName(sub.name, Boolean(v))
											}
										/>
										<span>{sub.name}</span>
									</label>
								))}
							</div>
						</div>
					)}

					<div className="grid grid-cols-2 gap-3">
						<Field>
							<FieldLabel htmlFor="share-countries">
								国家/地区过滤
							</FieldLabel>
							<Input
								id="share-countries"
								value={countries}
								onChange={(e) => setCountries(e.target.value)}
								placeholder="留空不限，如 HK, JP, US, SG"
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="share-platforms">
								解锁平台要求
							</FieldLabel>
							<Input
								id="share-platforms"
								value={platforms}
								onChange={(e) => setPlatforms(e.target.value)}
								placeholder="如 claude, openai, netflix"
							/>
						</Field>
					</div>

					<div className="grid grid-cols-3 gap-2.5">
						<Field>
							<FieldLabel htmlFor="share-min-speed">最低速度 KB/s</FieldLabel>
							<Input
								id="share-min-speed"
								type="number"
								min={0}
								value={minSpeed}
								onChange={(e) => setMinSpeed(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="share-max-lat">最大延迟 ms</FieldLabel>
							<Input
								id="share-max-lat"
								type="number"
								min={0}
								value={maxLatency}
								onChange={(e) => setMaxLatency(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="share-top-n">最多节点数</FieldLabel>
							<Input
								id="share-top-n"
								type="number"
								min={0}
								value={topN}
								onChange={(e) => setTopN(e.target.value)}
							/>
						</Field>
					</div>

					<Field>
						<FieldLabel htmlFor="share-exclude-name">
							排除节点名称正则
						</FieldLabel>
						<Input
							id="share-exclude-name"
							value={excludeName}
							onChange={(e) => setExcludeName(e.target.value)}
							placeholder="例如：剩余|过期|官网"
						/>
					</Field>
				</div>

				<Field>
					<FieldLabel htmlFor="share-remark">备注</FieldLabel>
					<Input
						id="share-remark"
						value={remark}
						onChange={(e) => setRemark(e.target.value)}
						placeholder="可选备注说明"
					/>
				</Field>

				<div className="flex items-center justify-between rounded-xl border border-border/70 px-3 py-2.5 text-sm">
					<span>启用该分享订阅</span>
					<Switch
						checked={enabled}
						onCheckedChange={(v) => setEnabled(Boolean(v))}
					/>
				</div>

				<div className="mt-auto flex items-center justify-end gap-2 border-t border-border pt-4">
					<Button
						type="button"
						variant="outline"
						onClick={() => onOpenChange(false)}
					>
						取消
					</Button>
					<Button type="submit" loading={isPending}>
						{isEdit ? "保存修改" : "创建订阅"}
					</Button>
				</div>
			</form>
		</Drawer>
	);
}
