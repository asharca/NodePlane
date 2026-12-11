import { createFileRoute } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { RequestError } from "@/components/request-state";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import { toast } from "@/lib/toast";
import { useAPIKey, useRegenerateAPIKey, useSubscriptions } from "@/queries";

export const Route = createFileRoute("/settings/export")({
	component: ExportSettingsPage,
});

const FORMATS = [
	{ value: "clash", label: "Clash / Mihomo 配置" },
	{ value: "base64", label: "Base64 通用订阅" },
	{ value: "routeros", label: "RouterOS 地址列表" },
] as const;
type ExportFormat = (typeof FORMATS)[number]["value"];

function ExportSettingsPage() {
	const apiKeyQuery = useAPIKey();
	const subsQuery = useSubscriptions();
	const regenMut = useRegenerateAPIKey();
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [subId, setSubId] = useState<string>("all");
	const [format, setFormat] = useState<ExportFormat>("clash");

	const apiKey = apiKeyQuery.data?.api_key ?? "";
	const subs = subsQuery.data?.subscriptions ?? [];
	const origin = typeof window !== "undefined" ? window.location.origin : "";
	const url =
		subId === "all"
			? `${origin}/api/export/all?token=${apiKey}&target=${format}`
			: `${origin}/api/export/${subId}?token=${apiKey}&target=${format}`;

	const handleRegenerate = () =>
		regenMut.mutate(undefined, {
			onSuccess: () => {
				toast.success("API Key 已重置 — 旧导出链接已立即失效");
				setConfirmOpen(false);
			},
			onError: (e) => toast.error(isApiError(e) ? e.message : "重置失败"),
		});

	return (
		<div className="space-y-4">
			<section className="rounded-xl border border-border bg-card/60 p-4 md:p-5">
				<h2 className="font-semibold text-foreground text-sm">API 密钥</h2>
				<p className="mt-0.5 mb-3 text-muted-foreground text-xs">
					用于鉴权订阅导出地址。重新生成后，所有历史导出链接将立即失效。
				</p>
				{apiKeyQuery.isLoading ? (
					<Skeleton className="h-8 w-full" />
				) : apiKeyQuery.isError ? (
					<RequestError
						compact
						title="API 密钥加载失败"
						onRetry={() => void apiKeyQuery.refetch()}
						retrying={apiKeyQuery.isFetching}
					/>
				) : (
					<div className="flex items-center gap-2">
						<code className="min-w-0 flex-1 truncate rounded-lg border border-border bg-background px-3 py-1.5 font-mono text-foreground text-xs">
							{apiKey || "—"}
						</code>
						<CopyButton text={apiKey} />
						<Button
							variant="outline"
							size="sm"
							className="text-danger"
							onClick={() => setConfirmOpen(true)}
						>
							<RefreshCw size={12} /> 重新生成
						</Button>
					</div>
				)}
			</section>

			<section className="rounded-xl border border-border bg-card/60 p-4 md:p-5">
				<h2 className="font-semibold text-foreground text-sm">
					节点分组导出地址
				</h2>
				<p className="mt-0.5 mb-3 text-muted-foreground text-xs">
					可将下列订阅链接导入 Mihomo 或代理客户端中使用。
				</p>
				<div className="flex flex-wrap items-center gap-2">
					<Select value={subId} onValueChange={(v) => v && setSubId(v)}>
						<SelectTrigger className="w-auto min-w-[11rem]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">全部节点分组</SelectItem>
							{subs.map((s) => (
								<SelectItem key={s.id} value={s.id}>
									{s.name || s.url}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={format}
						onValueChange={(v) => v && setFormat(v as ExportFormat)}
					>
						<SelectTrigger className="w-auto min-w-[13rem]">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{FORMATS.map((f) => (
								<SelectItem key={f.value} value={f.value}>
									{f.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<div className="mt-3 flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
					<code className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
						{url}
					</code>
					<CopyButton text={url} />
				</div>
			</section>

			<section className="rounded-xl border border-border bg-card/60 p-4 md:p-5">
				<h2 className="mb-3 font-semibold text-foreground text-sm">
					请求参数说明
				</h2>
				<div className="overflow-hidden rounded-lg border border-border bg-background">
					<table className="w-full text-muted-foreground text-xs">
						<tbody className="divide-y divide-border/70">
							<tr>
								<td className="w-28 px-3 py-2 font-mono text-primary">token</td>
								<td className="px-3 py-2">您的 API 密钥（必填）</td>
							</tr>
							<tr>
								<td className="w-28 px-3 py-2 font-mono text-primary">
									target
								</td>
								<td className="px-3 py-2">
									<code>clash</code>（默认）· <code>base64</code> ·{" "}
									<code>routeros</code>
								</td>
							</tr>
							<tr>
								<td className="w-28 px-3 py-2 font-mono text-primary">list</td>
								<td className="px-3 py-2">
									RouterOS 地址列表名称（默认 <code>clash_servers</code>）
								</td>
							</tr>
						</tbody>
					</table>
				</div>
			</section>

			<ConfirmDialog
				open={confirmOpen}
				onOpenChange={setConfirmOpen}
				title="确认重新生成 API 密钥？"
				description="重新生成后，所有现有导出链接会立即失效，使用旧密钥的客户端需要同步更新。"
				confirmLabel="重新生成"
				pending={regenMut.isPending}
				onConfirm={handleRegenerate}
			/>
		</div>
	);
}
