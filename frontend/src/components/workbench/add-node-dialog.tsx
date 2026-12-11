import { Cable, Link2, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@/components/ui/dialog";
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
import { useImportNodes } from "@/queries";

type Subscription = subscription.Subscription;
type SubscriptionTarget = Pick<Subscription, "id" | "name" | "url">;

const protocolNames: Record<string, string> = {
	hysteria: "Hysteria",
	hysteria2: "Hysteria 2",
	ss: "Shadowsocks",
	trojan: "Trojan",
	tuic: "TUIC",
	vless: "VLESS",
	vmess: "VMess",
};

function detectProtocol(value: string): string | null {
	const scheme = value
		.trim()
		.match(/^([a-z0-9-]+):\/\//i)?.[1]
		.toLowerCase();
	return scheme ? (protocolNames[scheme] ?? scheme.toUpperCase()) : null;
}

export function AddNodeDialog({
	open,
	onOpenChange,
	subscriptions,
	fixedSubscription,
	defaultSubscriptionId = "",
	onCreateSubscription,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	subscriptions?: Subscription[];
	fixedSubscription?: SubscriptionTarget;
	defaultSubscriptionId?: string;
	onCreateSubscription?: () => void;
}) {
	const [subscriptionId, setSubscriptionId] = useState(defaultSubscriptionId);
	const [content, setContent] = useState("");
	const availableSubscriptions = subscriptions ?? [];
	const targetSubscriptionId =
		fixedSubscription?.id ||
		subscriptionId ||
		availableSubscriptions[0]?.id ||
		"";
	const protocol = detectProtocol(content);

	// Seed once per open; query rerenders must not clear text while editing.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset only on open or target change
	useEffect(() => {
		if (!open) return;
		setSubscriptionId(
			defaultSubscriptionId || availableSubscriptions[0]?.id || "",
		);
		setContent("");
	}, [defaultSubscriptionId, open]);

	useEffect(() => {
		if (
			open &&
			!fixedSubscription &&
			!subscriptionId &&
			availableSubscriptions[0]?.id
		) {
			setSubscriptionId(availableSubscriptions[0].id);
		}
	}, [open, subscriptionId, fixedSubscription, availableSubscriptions]);

	const importMut = useImportNodes(targetSubscriptionId);

	const handleAdd = () => {
		const text = content.trim();
		if (!text) return;
		if (
			text
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean).length > 1
		) {
			toast.error("每次只能粘贴一条节点链接");
			return;
		}
		if (!targetSubscriptionId) {
			toast.error("请先选择目标节点分组");
			return;
		}
		importMut.mutate(
			{ content: text, append: true },
			{
				onSuccess: () => {
					toast.success("节点已添加");
					onOpenChange(false);
				},
				onError: (e) => toast.error(isApiError(e) ? e.message : "添加节点失败"),
			},
		);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-xl">
				<div className="flex items-start gap-3 pr-8">
					<div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-info-muted text-info">
						<Cable size={18} />
					</div>
					<div className="min-w-0">
						<DialogTitle>添加节点</DialogTitle>
						<DialogDescription>
							向指定节点分组追加一条分享链接，原有节点保持不变。
						</DialogDescription>
					</div>
				</div>

				<div className="mt-5 space-y-5">
					<div className="space-y-2">
						<Label className="text-xs">目标节点分组</Label>
						{fixedSubscription ? (
							<div className="flex items-center gap-3 rounded-lg border border-info-line bg-info-muted/40 px-3 py-2.5">
								<Link2 className="size-4 shrink-0 text-info" />
								<div className="min-w-0 flex-1">
									<p className="truncate font-medium text-foreground text-sm">
										{fixedSubscription.name || "当前分组"}
									</p>
									<p className="truncate font-mono text-[11px] text-muted-foreground">
										{fixedSubscription.url || "手动节点"}
									</p>
								</div>
								<Badge tone="info">当前</Badge>
							</div>
						) : availableSubscriptions.length > 0 ? (
							<Select
								value={targetSubscriptionId}
								onValueChange={(value) => setSubscriptionId(value ?? "")}
							>
								<SelectTrigger className="w-full" aria-label="目标节点分组">
									<SelectValue placeholder="选择一个节点分组" />
								</SelectTrigger>
								<SelectContent align="start">
									{availableSubscriptions.map((sub) => (
										<SelectItem key={sub.id} value={sub.id}>
											{sub.name || sub.url}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						) : (
							<div className="flex items-center justify-between gap-3 rounded-lg border border-border border-dashed px-3 py-2.5">
								<div>
									<p className="font-medium text-foreground text-sm">
										暂无远程分组
									</p>
									<p className="text-muted-foreground text-xs">
										请先创建一个远程订阅分组后再追加节点。
									</p>
								</div>
								{onCreateSubscription ? (
									<Button
										variant="outline"
										size="sm"
										onClick={() => {
											onOpenChange(false);
											onCreateSubscription();
										}}
									>
										<Plus size={13} /> 新建
									</Button>
								) : null}
							</div>
						)}
					</div>

					<div className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<Label htmlFor="node-link" className="text-xs">
								分享链接
							</Label>
							{protocol ? <Badge tone="neutral">{protocol}</Badge> : null}
						</div>
						<textarea
							id="node-link"
							value={content}
							onChange={(e) => setContent(e.target.value)}
							rows={5}
							placeholder="vmess://..."
							className="min-h-32 w-full resize-y rounded-lg border border-border-strong/75 bg-background p-3 font-mono text-xs leading-5 outline-none transition-colors placeholder:text-muted-foreground/65 hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-ring/25"
						/>
						<p className="text-[11px] text-muted-foreground">
							每次添加一条节点，不会覆盖现有节点。
						</p>
					</div>
				</div>

				<DialogFooter className="mt-6">
					<DialogClose>
						<Button variant="outline">取消</Button>
					</DialogClose>
					<Button
						variant="default"
						onClick={handleAdd}
						loading={importMut.isPending}
						disabled={!content.trim()}
					>
						<Cable size={14} /> 添加节点
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
