import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "@/lib/toast";
import {
	Field,
	FieldDescription,
	FieldLabel,
} from "@/components/layout-primitives";
import { IconButton } from "@/components/layout-primitives";
import { Select } from "@/components/ui/select";
import { Drawer } from "@/components/motion/drawer";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { useCreateRelayEntry, useUpdateRelayEntry } from "@/queries";

const PROTOCOL_OPTIONS = [
	{ value: "hysteria2", label: "Hysteria2" },
	{ value: "vless", label: "VLESS" },
	{ value: "anytls", label: "AnyTLS" },
	{ value: "trojan", label: "Trojan" },
	{ value: "ss", label: "Shadowsocks" },
	{ value: "socks5", label: "SOCKS5" },
];

export function RelayEntryDrawer({
	open,
	onOpenChange,
	entry,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	entry: gateway.RelayEntryItem | null;
}) {
	const isEdit = Boolean(entry);
	const [name, setName] = useState(entry?.name ?? "");
	const [protocol, setProtocol] = useState(entry?.protocol || "hysteria2");
	const [server, setServer] = useState(entry?.server ?? "");
	const [port, setPort] = useState(String(entry?.port ?? 11443));
	const [sni, setSni] = useState(entry?.sni ?? "");
	const [skipCert, setSkipCert] = useState(entry?.skip_cert_verify ?? false);
	const [defaultAuth, setDefaultAuth] = useState("");
	const [clearAuth, setClearAuth] = useState(false);
	const [upMbps, setUpMbps] = useState(String(entry?.up_mbps ?? 0));
	const [downMbps, setDownMbps] = useState(String(entry?.down_mbps ?? 0));
	const [sortOrder, setSortOrder] = useState(String(entry?.sort_order ?? 0));
	const [extraJSON, setExtraJSON] = useState(entry?.extra_json || "{}");
	const [enabled, setEnabled] = useState(entry?.enabled ?? true);

	const createMut = useCreateRelayEntry();
	const updateMut = useUpdateRelayEntry();
	const isPending = createMut.isPending || updateMut.isPending;

	useEffect(() => {
		if (!open) return;
		setName(entry?.name ?? "");
		setProtocol(entry?.protocol || "hysteria2");
		setServer(entry?.server ?? "");
		setPort(String(entry?.port ?? 11443));
		setSni(entry?.sni ?? "");
		setSkipCert(entry?.skip_cert_verify ?? false);
		setDefaultAuth("");
		setClearAuth(false);
		setUpMbps(String(entry?.up_mbps ?? 0));
		setDownMbps(String(entry?.down_mbps ?? 0));
		setSortOrder(String(entry?.sort_order ?? 0));
		setExtraJSON(entry?.extra_json || "{}");
		setEnabled(entry?.enabled ?? true);
	}, [open, entry]);

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		const portNum = Number.parseInt(port.trim(), 10);
		if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) {
			toast.error("端口必须在 1-65535 之间");
			return;
		}
		const common = {
			name: name.trim(),
			protocol,
			server: server.trim(),
			port: portNum,
			sni: sni.trim(),
			skip_cert_verify: skipCert,
			up_mbps: Math.max(0, Number.parseInt(upMbps || "0", 10) || 0),
			down_mbps: Math.max(0, Number.parseInt(downMbps || "0", 10) || 0),
			sort_order: Number.parseInt(sortOrder || "0", 10) || 0,
			extra_json: extraJSON.trim() || "{}",
			enabled,
		};

		if (entry) {
			updateMut.mutate(
				{
					id: entry.id,
					params: {
						...common,
						default_auth: defaultAuth.trim(),
						clear_default_auth: clearAuth,
					},
				},
				{
					onSuccess: () => {
						toast.success(`已更新中转入口「${common.name}」`);
						onOpenChange(false);
					},
					onError: (err) => {
						toast.error(isApiError(err) ? err.message : "更新中转入口失败");
					},
				},
			);
			return;
		}

		createMut.mutate(
			{
				...common,
				default_auth: defaultAuth.trim(),
			},
			{
				onSuccess: () => {
					toast.success(`已添加中转入口「${common.name}」`);
					onOpenChange(false);
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "创建中转入口失败");
				},
			},
		);
	};

	return (
		<Drawer
			open={open}
			onOpenChange={onOpenChange}
			ariaLabel={isEdit ? "编辑中转入口" : "新增中转入口"}
			className="w-[460px] max-w-[94vw]"
		>
			<div className="flex items-center justify-between border-b border-border px-5 py-4">
				<div>
					<h2 className="text-base font-semibold">
						{isEdit ? "编辑遵义中转入口" : "新增遵义中转入口"}
					</h2>
					<p className="mt-0.5 text-xs text-muted-foreground">
						用户订阅中的海外节点将通过该入口链路出海，便于网关统计流量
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
				<div className="grid grid-cols-2 gap-3">
					<Field>
						<FieldLabel htmlFor="relay-name">入口名称</FieldLabel>
						<Input
							id="relay-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder="例如：遵义移动-Hy2"
							required
						/>
					</Field>
					<Select
						label="协议"
						value={protocol}
						onValueChange={(v) => {
							if (!v) return;
							setProtocol(v);
						}}
						items={PROTOCOL_OPTIONS}
					/>
				</div>

				<div className="grid grid-cols-[1fr_110px] gap-3">
					<Field>
						<FieldLabel htmlFor="relay-server">公网地址 / 域名</FieldLabel>
						<Input
							id="relay-server"
							value={server}
							onChange={(e) => setServer(e.target.value)}
							placeholder="例如：hy2.rhzy.ai 或公网 IP"
							required
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor="relay-port">端口</FieldLabel>
						<Input
							id="relay-port"
							type="number"
							min={1}
							max={65535}
							value={port}
							onChange={(e) => setPort(e.target.value)}
							required
						/>
					</Field>
				</div>

				<Field>
					<FieldLabel htmlFor="relay-auth">
						默认认证凭据（密码 / UUID / user:pass）
					</FieldLabel>
					<Input
						id="relay-auth"
						type="password"
						value={defaultAuth}
						onChange={(e) => setDefaultAuth(e.target.value)}
						placeholder={
							entry?.has_default_auth
								? "已配置默认凭据，留空则保持不变"
								: "填写 Hysteria2 密码或 VLESS UUID"
						}
						disabled={clearAuth}
					/>
					{entry?.has_default_auth && (
						<label className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
							<Checkbox
								checked={clearAuth}
								onCheckedChange={(v) => setClearAuth(Boolean(v))}
							/>
							清空已保存的默认凭据
						</label>
					)}
				</Field>

				<div className="grid grid-cols-2 gap-3">
					<Field>
						<FieldLabel htmlFor="relay-sni">SNI / ServerName</FieldLabel>
						<Input
							id="relay-sni"
							value={sni}
							onChange={(e) => setSni(e.target.value)}
							placeholder="可选，如 rhzy.ai"
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor="relay-order">排序优先级</FieldLabel>
						<Input
							id="relay-order"
							type="number"
							value={sortOrder}
							onChange={(e) => setSortOrder(e.target.value)}
						/>
					</Field>
				</div>

				{protocol === "hysteria2" && (
					<div className="grid grid-cols-2 gap-3">
						<Field>
							<FieldLabel htmlFor="relay-up">上行带宽 (Mbps)</FieldLabel>
							<Input
								id="relay-up"
								type="number"
								min={0}
								value={upMbps}
								onChange={(e) => setUpMbps(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="relay-down">下行带宽 (Mbps)</FieldLabel>
							<Input
								id="relay-down"
								type="number"
								min={0}
								value={downMbps}
								onChange={(e) => setDownMbps(e.target.value)}
							/>
						</Field>
					</div>
				)}

				<Field>
					<FieldLabel htmlFor="relay-extra">附加 Mihomo 字段 (JSON)</FieldLabel>
					<Input
						id="relay-extra"
						className="font-mono text-xs"
						value={extraJSON}
						onChange={(e) => setExtraJSON(e.target.value)}
						placeholder='例如：{"alpn":["h3"],"obfs":"salamander"}'
					/>
					<FieldDescription>
						用于覆盖传输层参数（如 flow、alpn、cipher 等）
					</FieldDescription>
				</Field>

				<div className="flex items-center justify-between rounded-xl border border-border/70 px-3 py-2.5 text-sm">
					<span>跳过 TLS 证书校验 (skip-cert-verify)</span>
					<Switch
						checked={skipCert}
						onCheckedChange={(v) => setSkipCert(Boolean(v))}
					/>
				</div>

				<div className="flex items-center justify-between rounded-xl border border-border/70 px-3 py-2.5 text-sm">
					<span>启用该中转入口</span>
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
						{isEdit ? "保存修改" : "添加入口"}
					</Button>
				</div>
			</form>
		</Drawer>
	);
}
