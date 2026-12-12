import { Database } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { isApiError } from "@/lib/client";
import { toast } from "@/lib/toast";
import {
	useImportNodes,
	useRefreshSubscription,
	useSetFetchProxy,
	useTestFetch,
	useTestNodes,
} from "@/queries";

// NodeSourceMenu controls where a subscription's nodes come from: refresh from
// the URL (optionally tunneled through an existing node), paste them in
// manually, or test whether the URL is reachable. Nodes only change through
// these explicit actions — a check never re-fetches.
export function NodeSourceMenu({
	subscriptionId,
	hasUrl,
	viaNode,
}: {
	subscriptionId: string;
	hasUrl: boolean;
	viaNode: boolean;
}) {
	const [importOpen, setImportOpen] = useState(false);
	const [content, setContent] = useState("");
	const [proxyOpen, setProxyOpen] = useState(false);
	const [selectedNodeId, setSelectedNodeId] = useState("");
	const importMut = useImportNodes(subscriptionId);
	const refreshMut = useRefreshSubscription(subscriptionId);
	const testMut = useTestFetch(subscriptionId);
	const setProxyMut = useSetFetchProxy();
	const testNodesQuery = useTestNodes();

	const handleRefresh = () => {
		refreshMut.mutate(undefined, {
			onSuccess: (r) => toast.success(`已刷新 ${r.count} 个节点`),
			onError: (e) => toast.error(isApiError(e) ? e.message : "刷新失败"),
		});
	};

	const handleTest = () => {
		testMut.mutate(undefined, {
			onSuccess: (r) =>
				r.ok
					? toast.success(`订阅地址可达，共解析 ${r.count} 个节点`)
					: toast.error(r.error || "无法拉取该节点分组"),
			onError: (e) => toast.error(isApiError(e) ? e.message : "测试失败"),
		});
	};

	const handleImport = () => {
		const text = content.trim();
		if (!text) return;
		importMut.mutate(text, {
			onSuccess: (r) => {
				toast.success(`已导入 ${r.count} 个节点`);
				setContent("");
				setImportOpen(false);
			},
			onError: (e) => toast.error(isApiError(e) ? e.message : "导入失败"),
		});
	};

	const handleSaveProxy = () => {
		const node = (testNodesQuery.data?.nodes ?? []).find(
			(n) => n.id === selectedNodeId,
		);
		const config = node?.config ?? "";
		setProxyMut.mutate(
			{ id: subscriptionId, config },
			{
				onSuccess: () => {
					toast.success(
						config ? `已设置通过 ${node?.name} 拉取` : "已切换为直连拉取",
					);
					setProxyOpen(false);
				},
				onError: (e) => toast.error(isApiError(e) ? e.message : "保存失败"),
			},
		);
	};

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					aria-label="节点来源"
					className="inline-flex size-8 items-center justify-center rounded-xl border border-border bg-card text-foreground hover:bg-muted"
				>
					<Database size={14} />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuItem
						disabled={!hasUrl || refreshMut.isPending}
						onClick={handleRefresh}
					>
						从订阅链接刷新
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={!hasUrl || testMut.isPending}
						onClick={handleTest}
					>
						测试订阅连通性
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => setProxyOpen(true)}>
						{viaNode ? "通过节点拉取 ✓" : "通过节点拉取…"}
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => setImportOpen(true)}>
						导入节点…
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>

			<Dialog open={importOpen} onOpenChange={setImportOpen}>
				<DialogContent>
					<DialogTitle>导入节点</DialogTitle>
					<DialogDescription>
						粘贴 Clash YAML（proxies:）或 V2Ray / Base64
						订阅内容，将替换当前分组下的节点列表。
					</DialogDescription>
					<textarea
						value={content}
						onChange={(e) => setContent(e.target.value)}
						rows={10}
						placeholder={
							"proxies:\n  - {name: ..., type: ss, server: ..., port: ...}"
						}
						className="mt-3 w-full resize-y rounded-lg border border-border-strong/75 bg-background p-3 font-mono text-xs leading-5 outline-none transition-colors placeholder:text-muted-foreground/65 hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-ring/25"
					/>
					<DialogFooter>
						<DialogClose>
							<Button variant="outline">取消</Button>
						</DialogClose>
						<Button
							onClick={handleImport}
							loading={importMut.isPending}
							disabled={!content.trim()}
						>
							导入
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<Dialog open={proxyOpen} onOpenChange={setProxyOpen}>
				<DialogContent>
					<DialogTitle>通过节点拉取订阅</DialogTitle>
					<DialogDescription>
						当服务器无法直连目标订阅 URL 时，可指定通过已有节点中转拉取。
					</DialogDescription>
					<div className="mt-3">
						<Select value={selectedNodeId} onValueChange={setSelectedNodeId}>
							<SelectTrigger className="w-full">
								<SelectValue placeholder="直连（不使用代理）" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="">直连（不使用代理）</SelectItem>
								{(testNodesQuery.data?.nodes ?? []).map((n) => (
									<SelectItem key={n.id} value={n.id}>
										{n.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<DialogFooter>
						<DialogClose>
							<Button variant="outline">取消</Button>
						</DialogClose>
						<Button onClick={handleSaveProxy} loading={setProxyMut.isPending}>
							保存
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
