import { CheckCircle2, Play, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	Field,
	FieldDescription,
	FieldLabel,
	IconButton,
} from "@/components/layout-primitives";
import { Drawer } from "@/components/motion/drawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { isApiError } from "@/lib/client";
import type { gateway } from "@/lib/client.gen";
import { toast } from "@/lib/toast";
import {
	useCreateClashTemplate,
	usePreviewClashTemplate,
	useUpdateClashTemplate,
} from "@/queries";

const STARTER_CLASH_TEMPLATE = `port: 7890
socks-port: 7891
mixed-port: 7892
allow-lan: false
bind-address: 127.0.0.1
mode: rule
log-level: info
ipv6: true
proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - __PROXIES__
rules:
  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve
  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve
  - IP-CIDR,172.16.0.0/12,DIRECT,no-resolve
  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve
  - IP-CIDR,100.64.0.0/10,DIRECT,no-resolve
  - GEOIP,CN,DIRECT
  - MATCH,PROXY
`;

const PLACEHOLDER_CHIPS = [
	{ token: "__PROXIES__", label: "全部可用节点" },
	{ token: "__RELAY_PROXIES__", label: "仅遵义中转入口" },
	{ token: "__OVERSEAS_PROXIES__", label: "仅海外出口节点" },
] as const;

const SAMPLE_SHARE_SENTINEL = "__sample__";

export function ClashTemplateDrawer({
	open,
	onOpenChange,
	template,
	shares = [],
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	template: gateway.ClashTemplateItem | null;
	shares?: gateway.UserShareItem[];
}) {
	const isEdit = Boolean(template);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);

	const [name, setName] = useState(template?.name ?? "");
	const [description, setDescription] = useState(template?.description ?? "");
	const [isDefault, setIsDefault] = useState(template?.is_default ?? false);
	const [yamlContent, setYamlContent] = useState(
		template?.yaml_content || STARTER_CLASH_TEMPLATE,
	);
	const [previewShareID, setPreviewShareID] = useState("");
	const [previewResult, setPreviewResult] =
		useState<gateway.PreviewClashTemplateResponse | null>(null);

	const createMut = useCreateClashTemplate();
	const updateMut = useUpdateClashTemplate();
	const previewMut = usePreviewClashTemplate();
	const isPending = createMut.isPending || updateMut.isPending;

	useEffect(() => {
		if (!open) return;
		setName(template?.name ?? "");
		setDescription(template?.description ?? "");
		setIsDefault(template?.is_default ?? false);
		setYamlContent(template?.yaml_content || STARTER_CLASH_TEMPLATE);
		setPreviewShareID("");
		setPreviewResult(null);
	}, [open, template]);

	const shareSelectItems = useMemo(
		() => [
			{ value: SAMPLE_SHARE_SENTINEL, label: "示例节点（2 个中转入口）" },
			...shares.map((s) => ({
				value: s.id,
				label: `按用户预览：${s.name}`,
			})),
		],
		[shares],
	);

	const insertPlaceholder = (token: string) => {
		const el = textareaRef.current;
		if (!el) {
			setYamlContent((prev) => `${prev.trimEnd()}\n      - ${token}\n`);
			return;
		}
		const start = el.selectionStart ?? yamlContent.length;
		const end = el.selectionEnd ?? yamlContent.length;
		const next = `${yamlContent.slice(0, start)}${token}${yamlContent.slice(end)}`;
		setYamlContent(next);
		setPreviewResult(null);
		requestAnimationFrame(() => {
			el.focus();
			el.setSelectionRange(start + token.length, start + token.length);
		});
	};

	const handlePreview = () => {
		previewMut.mutate(
			{
				yaml_content: yamlContent,
				share_id: previewShareID,
			},
			{
				onSuccess: (res) => {
					setPreviewResult(res);
					toast.success(
						`校验通过：将下发 ${res.proxy_count} 个节点、${res.group_count} 个策略组、${res.rule_count} 条规则`,
					);
				},
				onError: (err) => {
					setPreviewResult(null);
					toast.error(isApiError(err) ? err.message : "模板校验失败");
				},
			},
		);
	};

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		const payload = {
			name: name.trim(),
			description: description.trim(),
			yaml_content: yamlContent,
			is_default: isDefault,
		};

		if (template) {
			updateMut.mutate(
				{ id: template.id, params: payload },
				{
					onSuccess: () => {
						toast.success(`已保存模板「${payload.name}」`);
						onOpenChange(false);
					},
					onError: (err) => {
						toast.error(isApiError(err) ? err.message : "保存模板失败");
					},
				},
			);
			return;
		}

		createMut.mutate(payload, {
			onSuccess: () => {
				toast.success(`已创建模板「${payload.name}」`);
				onOpenChange(false);
			},
			onError: (err) => {
				toast.error(isApiError(err) ? err.message : "创建模板失败");
			},
		});
	};

	return (
		<Drawer
			open={open}
			onOpenChange={onOpenChange}
			ariaLabel={isEdit ? "编辑 Clash 模板" : "新建 Clash 模板"}
			className="w-[740px] max-w-[96vw]"
		>
			<div className="flex items-center justify-between border-border border-b px-5 py-4">
				<div>
					<h2 className="font-semibold text-base">
						{isEdit ? `编辑 Clash 模板 · ${template?.name}` : "新建 Clash 模板"}
					</h2>
					<p className="mt-0.5 text-muted-foreground text-xs">
						订阅下发时会自动注入用户可用节点并展开占位符，模板修改后对所有绑定用户立即生效。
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
				<div className="flex flex-wrap items-end gap-3">
					<div className="min-w-[200px] flex-1">
						<Field>
							<FieldLabel htmlFor="tpl-name">模板名称</FieldLabel>
							<Input
								id="tpl-name"
								value={name}
								onChange={(e) => setName(e.target.value)}
								placeholder="例如：中国直连 / 国外代理"
								required
							/>
						</Field>
					</div>
					<div className="flex h-10 items-center gap-2 rounded-xl border border-border/70 px-3 text-xs">
						<span>设为默认模板</span>
						<Switch
							checked={isDefault}
							onCheckedChange={(v) => setIsDefault(Boolean(v))}
						/>
					</div>
				</div>

				<Field>
					<FieldLabel htmlFor="tpl-desc">说明（可选）</FieldLabel>
					<Input
						id="tpl-desc"
						value={description}
						onChange={(e) => setDescription(e.target.value)}
						placeholder="例如：国内和局域网直连，其余走用户可用节点"
					/>
				</Field>

				<div className="space-y-2">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<FieldLabel htmlFor="tpl-yaml">Clash YAML 模板正文</FieldLabel>
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="text-[11px] text-muted-foreground">
								插入占位符：
							</span>
							{PLACEHOLDER_CHIPS.map((chip) => (
								<button
									key={chip.token}
									type="button"
									onClick={() => insertPlaceholder(chip.token)}
									title={chip.label}
									className="rounded-md border border-border bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:bg-muted"
								>
									{chip.token}
								</button>
							))}
						</div>
					</div>

					<textarea
						ref={textareaRef}
						id="tpl-yaml"
						spellCheck={false}
						value={yamlContent}
						onChange={(e) => {
							setYamlContent(e.target.value);
							if (previewResult) setPreviewResult(null);
						}}
						rows={16}
						required
						className="w-full rounded-lg border border-border-strong/75 bg-background p-3 font-mono text-foreground text-xs leading-relaxed outline-none transition-colors hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-ring/25"
					/>
					<FieldDescription>
						请勿在模板中手写 <code className="font-mono">proxies:</code> 或{" "}
						<code className="font-mono">external-controller</code>；历史占位符{" "}
						<code className="font-mono">__CELERITY_PROXIES__</code>{" "}
						同样自动兼容。
					</FieldDescription>
				</div>

				<div className="space-y-2.5 rounded-xl border border-border/70 bg-muted/15 p-3.5">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex items-center gap-2">
							<Select
								label="预览节点来源"
								value={previewShareID || SAMPLE_SHARE_SENTINEL}
								onValueChange={(v) =>
									setPreviewShareID(v === SAMPLE_SHARE_SENTINEL ? "" : v)
								}
								items={shareSelectItems}
								className="w-60"
							/>
						</div>
						<Button
							type="button"
							size="sm"
							variant="outline"
							loading={previewMut.isPending}
							onClick={handlePreview}
						>
							<Play className="mr-1.5 size-3.5" />
							校验并预览编译结果
						</Button>
					</div>

					{previewResult && (
						<div className="space-y-2 border-border/60 border-t pt-2.5">
							<div className="flex flex-wrap items-center gap-2 text-xs">
								<Badge tone="success" className="gap-1">
									<CheckCircle2 className="size-3" />
									YAML 合法
								</Badge>
								<Badge tone="neutral">节点 {previewResult.proxy_count}</Badge>
								<Badge tone="neutral">策略组 {previewResult.group_count}</Badge>
								<Badge tone="neutral">规则 {previewResult.rule_count}</Badge>
								<span className="text-[11px] text-muted-foreground">
									（预览已自动脱敏节点密码）
								</span>
							</div>
							<pre className="max-h-60 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-[11px] text-foreground leading-relaxed">
								{previewResult.rendered_yaml}
							</pre>
						</div>
					)}
				</div>

				<div className="mt-auto flex items-center justify-end gap-2 border-border border-t pt-4">
					<Button
						type="button"
						variant="outline"
						onClick={() => onOpenChange(false)}
					>
						取消
					</Button>
					<Button type="submit" loading={isPending}>
						{isEdit ? "保存模板" : "创建模板"}
					</Button>
				</div>
			</form>
		</Drawer>
	);
}
