import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Drawer } from "@/components/motion/drawer";
import {
	Field,
	FieldDescription,
	FieldLabel,
} from "@/components/layout-primitives";
import { IconButton } from "@/components/layout-primitives";
import { Select } from "@/components/ui/select";
import { isApiError } from "@/lib/client";
import { useUpsertDeviceAlias } from "@/queries";

export interface DeviceAliasTarget {
	ip: string;
	customName?: string;
	dhcpHostname?: string;
	routerComment?: string;
	site?: string;
}

const AUTO_SITE_VALUE = "__auto__";

const SITE_OPTIONS = [
	{ value: AUTO_SITE_VALUE, label: "自动识别 / 不指定" },
	{ value: "贵阳", label: "贵阳" },
	{ value: "遵义", label: "遵义" },
	{ value: "远程代理", label: "远程代理" },
	{ value: "网关", label: "网关" },
];

export function DeviceAliasDrawer({
	open,
	onOpenChange,
	target,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	target: DeviceAliasTarget | null;
}) {
	const [customName, setCustomName] = useState(target?.customName ?? "");
	const [site, setSite] = useState(target?.site ?? "");
	const saveMut = useUpsertDeviceAlias();

	useEffect(() => {
		if (!open || !target) return;
		setCustomName(target.customName ?? "");
		setSite(target.site ?? "");
	}, [open, target]);

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!target?.ip) return;
		saveMut.mutate(
			{
				ip: target.ip,
				custom_name: customName.trim(),
				site: site.trim(),
			},
			{
				onSuccess: () => {
					toast.success(`已更新 ${target.ip} 的设备备注`);
					onOpenChange(false);
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "保存设备备注失败");
				},
			},
		);
	};

	return (
		<Drawer
			open={open}
			onOpenChange={onOpenChange}
			ariaLabel="编辑设备名称与归属站点"
			className="w-[420px] max-w-[92vw]"
		>
			<div className="flex items-center justify-between border-b border-border px-5 py-4">
				<div className="min-w-0">
					<h2 className="text-base font-semibold">设备备注设置</h2>
					<p className="mt-0.5 font-mono text-xs text-muted-foreground">
						{target?.ip || "—"}
					</p>
				</div>
				<IconButton
					label="关闭"
					icon={<X className="size-4" />}
					onClick={() => onOpenChange(false)}
				/>
			</div>

			<form onSubmit={handleSubmit} className="flex flex-1 flex-col gap-4 p-5">
				<Field>
					<FieldLabel htmlFor="device-custom-name">自定义显示名称</FieldLabel>
					<Input
						id="device-custom-name"
						value={customName}
						onChange={(e) => setCustomName(e.target.value)}
						placeholder="例如：张三 MacBook Pro / 贵阳财务机"
						autoFocus
					/>
					<FieldDescription>
						留空则回退显示路由器备注或 DHCP 主机名
					</FieldDescription>
				</Field>

				<Select
					label="所属站点 / 分组"
					value={site || AUTO_SITE_VALUE}
					onValueChange={(v) => {
						if (!v) return;
						setSite(v === AUTO_SITE_VALUE ? "" : v);
					}}
					items={SITE_OPTIONS}
					placeholder="选择所属站点"
				/>

				{(target?.routerComment || target?.dhcpHostname) && (
					<div className="space-y-1 rounded-xl border border-border/70 bg-muted/40 p-3 text-muted-foreground text-xs">
						<p className="font-medium text-foreground">路由器自动识别信息</p>
						{target.routerComment && <p>路由器备注：{target.routerComment}</p>}
						{target.dhcpHostname && <p>DHCP 主机名：{target.dhcpHostname}</p>}
					</div>
				)}

				<div className="mt-auto flex items-center justify-end gap-2 border-t border-border pt-4">
					<Button
						type="button"
						variant="outline"
						onClick={() => onOpenChange(false)}
					>
						取消
					</Button>
					<Button type="submit" disabled={saveMut.isPending}>
						{saveMut.isPending ? "保存中..." : "保存"}
					</Button>
				</div>
			</form>
		</Drawer>
	);
}
