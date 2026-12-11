import { Cable, Link2, SlidersHorizontal } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { isApiError } from "@/lib/client";
import type { subscription } from "@/lib/client.gen";
import { toast } from "@/lib/toast";
import { useCreateNodeGroup, useUpdateSubscription } from "@/queries";

type NodeGroup = subscription.Subscription;
type GroupKind = "subscription" | "node";

const NODE_SCHEME_RE =
	/^(vmess|vless|ss|ssr|trojan|hysteria|hysteria2|hy2|tuic|socks5|anytls):\/\//i;

function isValidHttpUrl(value: string): boolean {
	try {
		const u = new URL(value);
		return u.protocol === "http:" || u.protocol === "https:";
	} catch {
		return false;
	}
}

function detectProtocol(value: string): string | null {
	const scheme = value.trim().match(/^([a-z0-9-]+):\/\//i)?.[1];
	return scheme ? scheme.toUpperCase() : null;
}

function inferNameFromLink(value: string): string {
	const trimmed = value.trim();
	const hashIdx = trimmed.indexOf("#");
	if (hashIdx >= 0 && hashIdx < trimmed.length - 1) {
		try {
			return decodeURIComponent(trimmed.slice(hashIdx + 1)).trim();
		} catch {
			return trimmed.slice(hashIdx + 1).trim();
		}
	}
	try {
		const u = new URL(trimmed);
		if (u.protocol === "http:" || u.protocol === "https:") {
			return u.hostname.replace(/^www\./, "");
		}
	} catch {
		/* Ignore non-URL strings */
	}
	return "";
}

// One dialog for both node-group creation and editing.
export function NodeGroupDialog({
	open,
	onOpenChange,
	sub,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	sub?: NodeGroup | null;
}) {
	const editing = !!sub;
	const [kind, setKind] = useState<GroupKind>("subscription");
	const [name, setName] = useState("");
	const [url, setUrl] = useState("");
	const [nodeContent, setNodeContent] = useState("");
	const [enabled, setEnabled] = useState(true);
	const [urlError, setUrlError] = useState<string | null>(null);
	const [nodeError, setNodeError] = useState<string | null>(null);
	const [includeDead, setIncludeDead] = useState(false);
	const [exportSort, setExportSort] = useState("speed_desc");

	useEffect(() => {
		if (open) {
			setKind(sub?.kind === "node" ? "node" : "subscription");
			setName(sub?.name ?? "");
			setUrl(sub?.url ?? "");
			setNodeContent("");
			setEnabled(sub?.enabled ?? true);
			setIncludeDead(sub?.export_include_dead ?? false);
			setExportSort(sub?.export_sort ?? "speed_desc");
			setUrlError(null);
			setNodeError(null);
		}
	}, [open, sub]);

	const createMut = useCreateNodeGroup();
	const updateMut = useUpdateSubscription();
	const pending = createMut.isPending || updateMut.isPending;
	const protocol = detectProtocol(nodeContent);

	function handleUrlChange(nextVal: string) {
		const trimmed = nextVal.trim();
		// Intent-driven: auto-detect proxy node share link pasted into URL field
		if (!editing && NODE_SCHEME_RE.test(trimmed)) {
			setKind("node");
			setNodeContent(trimmed);
			setUrl("");
			setUrlError(null);
			if (!name.trim()) {
				const guessed = inferNameFromLink(trimmed);
				if (guessed) setName(guessed);
			}
			toast.info("已自动切换为「单节点」模式", { duration: 2400 });
			return;
		}
		setUrl(nextVal);
		if (urlError) setUrlError(null);
	}

	function handleNodeChange(nextVal: string) {
		setNodeContent(nextVal);
		if (nodeError) setNodeError(null);
		if (!editing && !name.trim()) {
			const guessed = inferNameFromLink(nextVal);
			if (guessed) setName(guessed);
		}
	}

	function submit(event?: FormEvent) {
		event?.preventDefault();
		const trimmedUrl = url.trim();
		const trimmedNode = nodeContent.trim();
		if (kind === "subscription" && !isValidHttpUrl(trimmedUrl)) {
			setUrlError("请输入有效的 http(s) URL");
			return;
		}
		if (kind === "node" && !editing && !trimmedNode) {
			setNodeError("请粘贴一条节点分享链接");
			return;
		}
		setUrlError(null);
		setNodeError(null);
		const onError = (e: unknown) =>
			toast.error(
				e instanceof Error ? e.message : isApiError(e) ? e.message : "请求失败",
			);

		if (editing && sub) {
			updateMut.mutate(
				{
					id: sub.id,
					params: {
						name: name.trim(),
						url: kind === "subscription" ? trimmedUrl : "",
						enabled,
						cron_expr: sub.cron_expr ?? "",
						clear_cron_expr: false,
						export_include_dead: includeDead,
						export_sort: exportSort,
					},
				},
				{
					onSuccess: () => {
						toast.success("节点分组已更新");
						onOpenChange(false);
					},
					onError,
				},
			);
			return;
		}

		createMut.mutate(
			{
				params: {
					kind,
					name: name.trim() || (kind === "node" ? "单节点" : ""),
					url: kind === "subscription" ? trimmedUrl : "",
					cron_expr: "",
					export_include_dead: includeDead,
					export_sort: exportSort,
				},
				nodeContent: kind === "node" ? trimmedNode : undefined,
			},
			{
				onSuccess: () => {
					toast.success("节点分组已创建");
					onOpenChange(false);
				},
				onError,
			},
		);
	}

	const submitDisabled =
		kind === "subscription" ? !url.trim() : !editing && !nodeContent.trim();

	const exportSummary = `${exportSort === "latency_asc" ? "按延迟升序" : "按下载速度降序"} · ${
		includeDead ? "包含不可用节点" : "仅导出可用节点"
	}`;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-xl">
				<div className="flex items-start gap-3 pr-8">
					<div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-info-muted text-info">
						<Cable size={18} />
					</div>
					<div className="min-w-0">
						<DialogTitle>
							{editing ? "编辑节点分组" : "新建节点分组"}
						</DialogTitle>
						<DialogDescription>
							粘贴远程订阅地址或单条分享链接，系统会自动识别协议类型。
						</DialogDescription>
					</div>
				</div>

				<form onSubmit={submit}>
					<div className="mt-5 space-y-4">
						<div className="space-y-2">
							<Label className="text-xs">分组类型</Label>
							<div className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-secondary/50 p-1">
								{(
									[
										["subscription", "远程订阅", "从订阅 URL 同步与更新节点"],
										["node", "单节点", "直接保存一条分享链接"],
									] as const
								).map(([value, label, hint]) => (
									<button
										key={value}
										type="button"
										disabled={editing}
										aria-pressed={kind === value}
										onClick={() => setKind(value)}
										className={
											kind === value
												? "rounded-md bg-background px-3 py-2 text-left shadow-sm ring-1 ring-border"
												: "rounded-md px-3 py-2 text-left text-muted-foreground hover:bg-background/70"
										}
									>
										<span className="block font-medium text-sm">{label}</span>
										<span className="mt-0.5 block text-[11px]">{hint}</span>
									</button>
								))}
							</div>
						</div>

						<div className="space-y-1.5">
							<Label htmlFor="group-name" className="text-xs">
								名称{" "}
								<span className="text-muted-foreground">
									（可选，留空自动提取）
								</span>
							</Label>
							<Input
								id="group-name"
								value={name}
								placeholder={
									kind === "node"
										? "例如：香港专线"
										: inferNameFromLink(url) || "例如：主力机场"
								}
								onChange={(e) => setName(e.target.value)}
							/>
						</div>

						{kind === "subscription" ? (
							<div className="space-y-1.5">
								<Label htmlFor="group-url" className="text-xs">
									订阅 URL
								</Label>
								<Input
									id="group-url"
									value={url}
									placeholder="https://…（直接粘贴 vmess/vless 等链接将自动识别）"
									className="font-mono"
									aria-invalid={!!urlError}
									onChange={(e) => handleUrlChange(e.target.value)}
								/>
								{urlError ? (
									<p className="text-danger text-xs">{urlError}</p>
								) : null}
							</div>
						) : editing ? (
							<div className="flex items-center gap-3 rounded-lg border border-info-line bg-info-muted/40 px-3 py-2.5">
								<Link2 className="size-4 shrink-0 text-info" />
								<p className="text-muted-foreground text-xs">
									该分组保存的是直接导入的单个节点。
								</p>
							</div>
						) : (
							<div className="space-y-2">
								<div className="flex items-center justify-between gap-2">
									<Label htmlFor="group-node" className="text-xs">
										节点分享链接
									</Label>
									{protocol ? <Badge tone="info">{protocol}</Badge> : null}
								</div>
								<textarea
									id="group-node"
									value={nodeContent}
									onChange={(e) => handleNodeChange(e.target.value)}
									rows={5}
									placeholder="vmess://..."
									aria-invalid={!!nodeError}
									className="min-h-32 w-full resize-y rounded-lg border border-border-strong/75 bg-background p-3 font-mono text-xs leading-5 outline-none transition-colors placeholder:text-muted-foreground/65 hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-ring/25"
								/>
								<p className="text-[11px] text-muted-foreground">
									支持粘贴 vmess、vless、ss、trojan、hysteria 或 tuic 链接。
								</p>
								{nodeError ? (
									<p className="text-danger text-xs">{nodeError}</p>
								) : null}
							</div>
						)}

						{editing ? (
							<Checkbox
								checked={enabled}
								onCheckedChange={(v) => setEnabled(v === true)}
								label="启用此分组"
							/>
						) : null}

						{/* Progressive disclosure: keep export tuning collapsed during quick creation */}
						<Disclosure
							icon={<SlidersHorizontal className="size-3.5" />}
							title="高级导出设置"
							summary={exportSummary}
							defaultOpen={
								editing && (includeDead || exportSort !== "speed_desc")
							}
						>
							<div className="space-y-3">
								<div className="space-y-1.5">
									<Label htmlFor="group-sort" className="text-xs">
										导出排序方式
									</Label>
									<Select
										value={exportSort}
										onValueChange={(v) => v && setExportSort(v)}
									>
										<SelectTrigger id="group-sort" className="w-full">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="speed_desc">
												下载速度（高→低）
											</SelectItem>
											<SelectItem value="latency_asc">延迟（低→高）</SelectItem>
										</SelectContent>
									</Select>
								</div>
								<Checkbox
									checked={includeDead}
									onCheckedChange={(v) => setIncludeDead(v === true)}
									label="导出时包含不可用节点"
									className="text-xs"
								/>
							</div>
						</Disclosure>
					</div>

					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							onClick={() => onOpenChange(false)}
						>
							取消
						</Button>
						<Button
							type="submit"
							variant="default"
							loading={pending}
							disabled={submitDisabled}
						>
							{editing ? "保存" : "创建分组"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

// Kept as a source-compatible alias for routes/components outside the main workbench.
export const SubscriptionDialog = NodeGroupDialog;
