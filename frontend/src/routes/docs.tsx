import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	ArrowRight,
	BookOpen,
	Check,
	ChevronLeft,
	ChevronRight,
	Copy,
	Hash,
	Menu,
	Moon,
	Search,
	Sun,
	X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
	Alert,
	AlertContent,
	AlertDescription,
	AlertIcon,
	AlertTitle,
} from "@/components/motion/alert";
import { NodePlaneBrand } from "@/components/nodeplane-brand";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	DEFAULT_DOC_ID,
	DOC_GROUPS,
	DOC_PAGES,
	type DocBlock,
	type DocPage,
	docPageToMarkdown,
	getDocAdjacent,
	getDocPage,
} from "@/data/nodeplane-docs";
import { isAuthenticated } from "@/lib/auth";
import { useTheme } from "@/lib/theme";

export const Route = createFileRoute("/docs")({
	validateSearch: (search: Record<string, unknown>) => ({
		topic: typeof search.topic === "string" ? search.topic : undefined,
	}),
	component: DocsRoutePage,
});

function DocsRoutePage() {
	const { topic } = Route.useSearch();
	const navigate = useNavigate();
	return (
		<DocsScreen
			topic={topic}
			onSelectTopic={(id) => {
				void navigate({ to: "/docs", search: { topic: id } });
			}}
		/>
	);
}

function pageMatchesQuery(page: DocPage, q: string): boolean {
	if (!q) return true;
	const needle = q.toLowerCase();
	if (
		page.title.toLowerCase().includes(needle) ||
		page.description.toLowerCase().includes(needle) ||
		page.leadCallout.title.toLowerCase().includes(needle) ||
		page.leadCallout.text.toLowerCase().includes(needle)
	) {
		return true;
	}
	return page.sections.some((sec) => {
		if (sec.title.toLowerCase().includes(needle)) return true;
		return sec.blocks.some((blk) => {
			if (blk.type === "paragraph") return blk.text.toLowerCase().includes(needle);
			if (blk.type === "callout") {
				return (
					blk.title.toLowerCase().includes(needle) ||
					blk.text.toLowerCase().includes(needle)
				);
			}
			if (blk.type === "list") {
				return blk.items.some((i) => i.toLowerCase().includes(needle));
			}
			if (blk.type === "steps") {
				return blk.items.some(
					(s) =>
						s.title.toLowerCase().includes(needle) ||
						s.detail.toLowerCase().includes(needle),
				);
			}
			if (blk.type === "code") {
				return (
					(blk.title?.toLowerCase().includes(needle) ?? false) ||
					blk.code.toLowerCase().includes(needle)
				);
			}
			if (blk.type === "table") {
				return blk.rows.some((r) =>
					r.some((c) => c.text.toLowerCase().includes(needle)),
				);
			}
			return false;
		});
	});
}

function CodeBlockCard({
	title,
	language,
	code,
}: {
	title?: string;
	language?: string;
	code: string;
}) {
	const [copied, setCopied] = useState(false);

	async function handleCopy() {
		try {
			await navigator.clipboard?.writeText(code);
			setCopied(true);
			toast.success("已复制代码片段");
			setTimeout(() => setCopied(false), 1800);
		} catch {
			toast.error("复制失败");
		}
	}

	return (
		<div className="overflow-hidden rounded-xl border border-border bg-muted/30">
			<div className="flex items-center justify-between border-b border-border/70 bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground">
				<span className="font-medium text-foreground/90">
					{title || language || "示例"}
				</span>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					className="h-7 px-2 text-xs"
					onClick={() => void handleCopy()}
				>
					{copied ? (
						<Check className="size-3.5 text-success" />
					) : (
						<Copy className="size-3.5" />
					)}
					{copied ? "已复制" : "复制"}
				</Button>
			</div>
			<pre className="overflow-x-auto p-4 font-mono text-xs leading-6 text-foreground">
				<code>{code}</code>
			</pre>
		</div>
	);
}

function renderBlock(
	block: DocBlock,
	idx: number,
	onSelectTopic: (id: string) => void,
) {
	switch (block.type) {
		case "paragraph":
			return (
				<p key={idx} className="text-sm leading-7 text-muted-foreground">
					{block.text}
				</p>
			);
		case "callout":
			return (
				<Alert key={idx} variant={block.variant ?? "info"}>
					<AlertIcon />
					<AlertContent>
						<AlertTitle>{block.title}</AlertTitle>
						<AlertDescription className="text-xs leading-6">
							{block.text}
						</AlertDescription>
					</AlertContent>
				</Alert>
			);
		case "list":
			return (
				<ul key={idx} className="space-y-2 text-sm leading-7 text-muted-foreground">
					{block.items.map((item) => {
						const sep = item.indexOf("：");
						return (
							<li key={item} className="flex items-start gap-2.5">
								<span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-primary/70" />
								<span>
									{sep > 0 && sep < 24 ? (
										<>
											<strong className="font-medium text-foreground">
												{item.slice(0, sep + 1)}
											</strong>
											{item.slice(sep + 1)}
										</>
									) : (
										item
									)}
								</span>
							</li>
						);
					})}
				</ul>
			);
		case "steps":
			return (
				<div key={idx} className="grid gap-3">
					{block.items.map((step) => (
						<div
							key={step.title}
							className="rounded-xl border border-border bg-card p-4"
						>
							<p className="text-sm font-semibold text-foreground">
								{step.title}
							</p>
							<p className="mt-1.5 text-xs leading-6 text-muted-foreground">
								{step.detail}
							</p>
						</div>
					))}
				</div>
			);
		case "table":
			return (
				<div
					key={idx}
					className="overflow-x-auto rounded-xl border border-border bg-card"
				>
					<table className="w-full text-left text-xs">
						<thead>
							<tr className="border-b border-border bg-muted/35 text-muted-foreground">
								{block.headers.map((h) => (
									<th key={h} className="px-3.5 py-2.5 font-medium">
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody className="divide-y divide-border">
							{block.rows.map((row, rIdx) => (
								<tr key={`${row[0]?.text ?? rIdx}`} className="hover:bg-muted/20">
									{row.map((cell, cIdx) => (
										<td
											key={`${cIdx}-${cell.text}`}
											className={`px-3.5 py-2.5 align-top leading-6 ${
												cell.mono ? "font-mono text-foreground" : "text-muted-foreground"
											}`}
										>
											{cell.topicId ? (
												<button
													type="button"
													onClick={() => onSelectTopic(cell.topicId!)}
													className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
												>
													<span>{cell.text}</span>
													<ArrowRight className="size-3" />
												</button>
											) : cell.route ? (
												<a
													href={cell.route}
													className="font-medium text-primary hover:underline"
												>
													{cell.text}
												</a>
											) : (
												cell.text
											)}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			);
		case "code":
			return (
				<CodeBlockCard
					key={idx}
					title={block.title}
					language={block.language}
					code={block.code}
				/>
			);
	}
}

export function DocsScreen({
	topic: controlledTopic,
	onSelectTopic,
}: {
	topic?: string;
	onSelectTopic?: (id: string) => void;
}) {
	const { theme, toggle: toggleTheme } = useTheme();
	const searchRef = useRef<HTMLInputElement>(null);

	const [mounted, setMounted] = useState(false);
	const [localTopic, setLocalTopic] = useState(
		controlledTopic || DEFAULT_DOC_ID,
	);
	const [query, setQuery] = useState("");
	const [mobileNavOpen, setMobileNavOpen] = useState(false);
	const [copiedMd, setCopiedMd] = useState(false);
	const [activeSectionId, setActiveSectionId] = useState<string>("");

	useEffect(() => setMounted(true), []);

	useEffect(() => {
		if (controlledTopic) {
			setLocalTopic(controlledTopic);
		}
	}, [controlledTopic]);

	useEffect(() => {
		function onKeyDown(e: KeyboardEvent) {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				searchRef.current?.focus();
			}
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	const activeId = controlledTopic || localTopic || DEFAULT_DOC_ID;
	const page = getDocPage(activeId);
	const { prev, next } = getDocAdjacent(page.id);
	const authed = mounted && isAuthenticated();

	useEffect(() => {
		setActiveSectionId(page.sections[0]?.id ?? "");
		if (typeof window !== "undefined") {
			window.scrollTo({ top: 0 });
		}
	}, [page.id, page.sections]);

	const filteredGroups = useMemo(() => {
		const trimmed = query.trim();
		const pageById = new Map(DOC_PAGES.map((p) => [p.id, p]));
		return DOC_GROUPS.map((group) => ({
			...group,
			pages: group.pageIds
				.map((id) => pageById.get(id))
				.filter((p): p is DocPage => Boolean(p))
				.filter((p) => pageMatchesQuery(p, trimmed)),
		})).filter((g) => g.pages.length > 0);
	}, [query]);

	function selectTopic(id: string) {
		setLocalTopic(id);
		setMobileNavOpen(false);
		onSelectTopic?.(id);
	}

	async function handleCopyMarkdown() {
		try {
			await navigator.clipboard?.writeText(docPageToMarkdown(page));
			setCopiedMd(true);
			toast.success("已复制本页 Markdown");
			setTimeout(() => setCopiedMd(false), 1800);
		} catch {
			toast.error("复制失败");
		}
	}

	async function handleCopyAnchor(sectionId: string) {
		setActiveSectionId(sectionId);
		const el = document.getElementById(sectionId);
		el?.scrollIntoView({ behavior: "smooth", block: "start" });
		if (typeof window !== "undefined") {
			const url = `${window.location.origin}/docs?topic=${encodeURIComponent(page.id)}#${sectionId}`;
			try {
				await navigator.clipboard?.writeText(url);
				toast.success("已复制段落链接");
			} catch {
				// Clipboard is optional in restricted environments.
			}
		}
	}

	const sidebarContent = (
		<div className="flex h-full flex-col gap-4">
			<div className="relative">
				<Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
				<input
					ref={searchRef}
					type="search"
					aria-label="搜索文档"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					placeholder="搜索文档..."
					className="h-9 w-full rounded-lg border border-border bg-background pr-12 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
				/>
				<kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
					⌘K
				</kbd>
			</div>

			<nav aria-label="文档目录" className="flex-1 space-y-5 overflow-y-auto pr-1">
				{filteredGroups.length === 0 ? (
					<p className="px-2 py-4 text-xs text-muted-foreground">
						没有匹配「{query}」的文档条目
					</p>
				) : (
					filteredGroups.map((group) => (
						<div key={group.id} className="space-y-1.5">
							<p className="px-2.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
								{group.title}
							</p>
							<div className="space-y-0.5">
								{group.pages.map((p) => {
									const active = p.id === page.id;
									return (
										<button
											key={p.id}
											type="button"
											onClick={() => selectTopic(p.id)}
											className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
												active
													? "bg-primary/10 font-medium text-primary"
													: "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
											}`}
										>
											<span className="truncate">{p.title}</span>
										</button>
									);
								})}
							</div>
						</div>
					))
				)}
			</nav>
		</div>
	);

	return (
		<div className="min-h-dvh bg-[var(--workspace-shell-background)] text-foreground">
			{/* Top sticky navigation bar */}
			<header className="sticky top-0 z-30 border-b border-border/70 bg-background/85 backdrop-blur-md">
				<div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-3 px-4 sm:px-6">
					<div className="flex items-center gap-2.5 min-w-0">
						<Button
							type="button"
							variant="ghost"
							size="icon"
							className="lg:hidden"
							aria-label="打开文档导航"
							onClick={() => setMobileNavOpen((v) => !v)}
						>
							{mobileNavOpen ? (
								<X className="size-4" />
							) : (
								<Menu className="size-4" />
							)}
						</Button>
						<Link to="/docs" search={{ topic: DEFAULT_DOC_ID }}>
							<NodePlaneBrand />
						</Link>
						<Badge tone="neutral" className="hidden sm:inline-flex">
							<BookOpen className="mr-1 size-3" />
							使用文档
						</Badge>
					</div>

					<div className="flex items-center gap-2">
						<Link to="/portal">
							<Button variant="outline" size="sm">
								自助门户
							</Button>
						</Link>
						<Link to={authed ? "/" : "/login"}>
							<Button variant="ghost" size="sm">
								{authed ? "进入控制台" : "登录"}
							</Button>
						</Link>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							aria-label={
								theme === "dark" ? "切换到浅色模式" : "切换到深色模式"
							}
							onClick={toggleTheme}
						>
							{theme === "dark" ? (
								<Sun className="size-4" />
							) : (
								<Moon className="size-4" />
							)}
						</Button>
					</div>
				</div>
			</header>

			{/* Mobile drawer */}
			{mobileNavOpen && (
				<div className="fixed inset-x-0 top-14 bottom-0 z-20 overflow-y-auto border-b border-border bg-background p-4 lg:hidden">
					{sidebarContent}
				</div>
			)}

			{/* 3-Column Fumadocs Layout */}
			<div className="mx-auto flex max-w-[1440px] gap-6 px-4 sm:px-6">
				<aside className="hidden lg:sticky lg:top-14 lg:flex lg:h-[calc(100dvh-3.5rem)] lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-border/70 lg:py-6 lg:pr-5">
					{sidebarContent}
				</aside>

				<main className="min-w-0 flex-1 py-8 lg:px-6 xl:px-10">
					<article className="mx-auto max-w-3xl space-y-8">
						{/* Breadcrumb & Header */}
						<div className="space-y-4 border-b border-border/70 pb-6">
							<div className="flex flex-wrap items-center justify-between gap-3">
								<div className="flex items-center gap-2 text-xs text-muted-foreground">
									<span>{page.groupTitle}</span>
									<span>/</span>
									<span className="font-medium text-foreground">
										{page.title}
									</span>
								</div>
								<div className="flex items-center gap-2">
									<span className="hidden text-xs text-muted-foreground sm:inline">
										{page.updatedLabel}
									</span>
									<Button
										type="button"
										size="sm"
										variant="outline"
										onClick={() => void handleCopyMarkdown()}
									>
										{copiedMd ? (
											<Check className="size-3.5 text-success" />
										) : (
											<Copy className="size-3.5" />
										)}
										复制 Markdown
									</Button>
								</div>
							</div>

							<h1 className="text-3xl font-bold tracking-tight text-foreground">
								{page.title}
							</h1>
							<p className="text-base leading-7 text-muted-foreground">
								{page.description}
							</p>
						</div>

						{/* Lead Callout */}
						<Alert variant={page.leadCallout.variant ?? "info"}>
							<AlertIcon />
							<AlertContent>
								<AlertTitle>{page.leadCallout.title}</AlertTitle>
								<AlertDescription className="text-xs leading-6">
									{page.leadCallout.text}
								</AlertDescription>
							</AlertContent>
						</Alert>

						{/* Sections */}
						<div className="space-y-10">
							{page.sections.map((sec) => (
								<section
									key={sec.id}
									id={sec.id}
									className="scroll-mt-20 space-y-4"
								>
									<div className="group flex items-center gap-2 border-b border-border/50 pb-2">
										<h2 className="text-xl font-semibold tracking-tight text-foreground">
											{sec.title}
										</h2>
										<button
											type="button"
											aria-label={`复制「${sec.title}」锚点链接`}
											onClick={() => void handleCopyAnchor(sec.id)}
											className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100"
										>
											<Hash className="size-3.5" />
										</button>
									</div>
									<div className="space-y-4">
										{sec.blocks.map((blk, idx) =>
											renderBlock(blk, idx, selectTopic),
										)}
									</div>
								</section>
							))}
						</div>

						{/* Prev / Next Footer Navigation */}
						<div className="grid gap-3 border-t border-border/70 pt-6 sm:grid-cols-2">
							{prev ? (
								<button
									type="button"
									onClick={() => selectTopic(prev.id)}
									className="flex flex-col items-start gap-1 rounded-xl border border-border bg-card p-4 text-left transition-colors hover:border-primary/40 hover:bg-muted/30"
								>
									<span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
										<ChevronLeft className="size-3.5" />
										上一页
									</span>
									<span className="text-sm font-semibold text-foreground">
										{prev.title}
									</span>
								</button>
							) : (
								<div />
							)}

							{next ? (
								<button
									type="button"
									onClick={() => selectTopic(next.id)}
									className="flex flex-col items-end gap-1 rounded-xl border border-border bg-card p-4 text-right transition-colors hover:border-primary/40 hover:bg-muted/30"
								>
									<span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
										下一页
										<ChevronRight className="size-3.5" />
									</span>
									<span className="text-sm font-semibold text-foreground">
										{next.title}
									</span>
								</button>
							) : (
								<div />
							)}
						</div>
					</article>
				</main>

				{/* Right Sticky On-This-Page TOC */}
				<aside className="hidden xl:sticky xl:top-14 xl:block xl:h-[calc(100dvh-3.5rem)] xl:w-56 xl:shrink-0 xl:py-8">
					<div className="space-y-3 border-l border-border/70 pl-4">
						<p className="text-xs font-semibold text-foreground">本页目录</p>
						<ul className="space-y-2 text-xs">
							{page.sections.map((sec) => (
								<li key={sec.id}>
									<button
										type="button"
										onClick={() => {
											setActiveSectionId(sec.id);
											document
												.getElementById(sec.id)
												?.scrollIntoView({ behavior: "smooth", block: "start" });
										}}
										className={`text-left leading-5 transition-colors ${
											activeSectionId === sec.id
												? "font-medium text-primary"
												: "text-muted-foreground hover:text-foreground"
										}`}
									>
										{sec.title}
									</button>
								</li>
							))}
						</ul>
					</div>
				</aside>
			</div>
		</div>
	);
}
