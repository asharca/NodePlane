import { useNavigate } from "@tanstack/react-router";
import {
	ArrowRight,
	BookOpen,
	CornerDownLeft,
	ExternalLink,
	Layers3,
	Moon,
	PanelLeft,
	RefreshCw,
	Search,
	Settings2,
	Sun,
	Terminal,
	UserRound,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Badge } from "@/components/ui/badge";
import { Kbd } from "@/components/ui/kbd";
import { isApiError } from "@/lib/client";
import { EASE_OUT } from "@/lib/ease";
import { groupDisplayName, groupSourceLabel } from "@/lib/group-view";
import { useFocusTrap } from "@/lib/hooks/use-focus-trap";
import { WORKSPACE_NAV } from "@/lib/navigation";
import { getModKeyLabel, useRegisteredPageCommands } from "@/lib/shortcuts";
import { useTheme } from "@/lib/theme";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
	useGatewayConfig,
	useRefreshGatewayProviders,
	useSubscriptions,
} from "@/queries";

interface PaletteItem {
	id: string;
	group: string;
	label: string;
	description?: string;
	keywords?: string;
	icon?: ReactNode;
	badge?: string;
	run: () => void;
}

const SETTINGS_SUBPAGES = [
	{ to: "/settings/general", label: "常规设置", keywords: "测速 smtp general" },
	{
		to: "/settings/gateway",
		label: "Mihomo 网关配置",
		keywords: "gateway mihomo claude",
	},
	{
		to: "/settings/notify",
		label: "通知渠道",
		keywords: "webhook telegram email notify",
	},
	{
		to: "/settings/export",
		label: "导出接口与 API 密钥",
		keywords: "api key clash base64 export",
	},
	{
		to: "/settings/export-tags",
		label: "导出节点标签",
		keywords: "tags export",
	},
	{
		to: "/settings/account",
		label: "账号安全",
		keywords: "password profile account",
	},
] as const;

export function CommandPalette({
	open,
	onOpenChange,
	onToggleSidebar,
	currentPageLabel,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onToggleSidebar: () => void;
	currentPageLabel: string;
}) {
	const navigate = useNavigate();
	const { theme, toggle: toggleTheme } = useTheme();
	const reduce = useReducedMotion();
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const panelRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	const pageCommands = useRegisteredPageCommands();
	const subsQuery = useSubscriptions();
	const gatewayConfig = useGatewayConfig();
	const refreshMihomoMut = useRefreshGatewayProviders();

	const subs = subsQuery.data?.subscriptions ?? [];
	const celerityUrl = gatewayConfig.data?.config.celerity_panel_url ?? "";

	useFocusTrap(open, panelRef, {
		onEscape: () => onOpenChange(false),
	});

	useEffect(() => {
		if (!open) return;
		setQuery("");
		setActiveIndex(0);
		requestAnimationFrame(() => inputRef.current?.focus());
	}, [open]);

	const items = useMemo<PaletteItem[]>(() => {
		const list: PaletteItem[] = [];

		// 1. Context-aware commands registered by the active page
		for (const cmd of pageCommands) {
			list.push({
				id: `ctx:${cmd.id}`,
				group: `当前页面 · ${currentPageLabel}`,
				label: cmd.label,
				description: cmd.description,
				keywords: cmd.keywords?.join(" "),
				icon: cmd.icon ?? <Terminal className="size-4" />,
				run: cmd.run,
			});
		}

		// 2. Live node groups quick-jump
		for (const sub of subs) {
			const name = groupDisplayName(sub);
			const source = groupSourceLabel(sub);
			list.push({
				id: `sub:${sub.id}`,
				group: "直达节点分组",
				label: name,
				description: source,
				keywords: `${name} ${source} ${sub.kind} 分组 订阅`,
				icon: <Layers3 className="size-4" />,
				badge: sub.enabled ? "已启用" : "已暂停",
				run: () => void navigate({ to: "/", search: { sub: sub.id } }),
			});
		}

		// 3. Primary workspace navigation
		for (const nav of WORKSPACE_NAV) {
			const Icon = nav.icon;
			list.push({
				id: `nav:${nav.id}`,
				group: "工作区导航",
				label: nav.label,
				keywords: `${nav.id} ${nav.to} 跳转 导航`,
				icon: <Icon className="size-4" />,
				run: () => void navigate({ to: nav.to }),
			});
		}

		// 4. Settings sub-pages
		for (const subpage of SETTINGS_SUBPAGES) {
			list.push({
				id: `settings:${subpage.to}`,
				group: "系统设置",
				label: subpage.label,
				keywords: subpage.keywords,
				icon: <Settings2 className="size-4" />,
				run: () => void navigate({ to: subpage.to }),
			});
		}

		// 5. Global quick actions & utilities
		list.push(
			{
				id: "action:refresh-mihomo",
				group: "全局快捷操作",
				label: "立即刷新 Mihomo 全部订阅池",
				description: "同步最新节点测速结果至网关",
				keywords: "mihomo refresh sync 同步 刷新",
				icon: <RefreshCw className="size-4" />,
				run: () => {
					refreshMihomoMut.mutate([], {
						onSuccess: (res) =>
							toast.success(
								`Mihomo 已同步 ${res.sync_log.providers.length} 个订阅池`,
							),
						onError: (e) =>
							toast.error(isApiError(e) ? e.message : "Mihomo 刷新失败"),
					});
				},
			},
			{
				id: "action:portal",
				group: "全局快捷操作",
				label: "打开员工自助门户 (/portal)",
				keywords: "portal 自助 员工",
				icon: <UserRound className="size-4" />,
				run: () => void navigate({ to: "/portal" }),
			},
			{
				id: "action:toggle-theme",
				group: "偏好与帮助",
				label: theme === "dark" ? "切换为浅色模式" : "切换为深色模式",
				keywords: "theme dark light 主题 浅色 深色",
				icon:
					theme === "dark" ? (
						<Sun className="size-4" />
					) : (
						<Moon className="size-4" />
					),
				run: () => toggleTheme(),
			},
			{
				id: "action:toggle-sidebar",
				group: "偏好与帮助",
				label: "折叠 / 展开左侧导航栏",
				keywords: "sidebar 侧栏 折叠 展开",
				icon: <PanelLeft className="size-4" />,
				run: onToggleSidebar,
			},
			{
				id: "action:docs",
				group: "偏好与帮助",
				label: "打开使用文档",
				keywords: "docs help 文档",
				icon: <BookOpen className="size-4" />,
				run: () => {
					window.location.href = "/docs/";
				},
			},
		);

		if (celerityUrl) {
			list.push({
				id: "action:celerity",
				group: "偏好与帮助",
				label: "打开 Celerity 面板",
				keywords: "celerity panel external",
				icon: <ExternalLink className="size-4" />,
				run: () => {
					window.open(celerityUrl, "_blank", "noopener,noreferrer");
				},
			});
		}

		return list;
	}, [
		pageCommands,
		currentPageLabel,
		subs,
		navigate,
		theme,
		toggleTheme,
		onToggleSidebar,
		celerityUrl,
		refreshMihomoMut,
	]);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) {
			const shownSubs = new Set(subs.slice(0, 5).map((s) => `sub:${s.id}`));
			return items.filter((item) => {
				if (item.id.startsWith("sub:")) return shownSubs.has(item.id);
				if (item.id.startsWith("settings:")) return false;
				return true;
			});
		}
		const tokens = q.split(/\s+/).filter(Boolean);
		return items.filter((item) => {
			const hay =
				`${item.label} ${item.description ?? ""} ${item.keywords ?? ""} ${item.group}`.toLowerCase();
			return tokens.every((tok) => hay.includes(tok));
		});
	}, [items, query, subs]);

	const grouped = useMemo(() => {
		const map = new Map<
			string,
			Array<{ item: PaletteItem; flatIndex: number }>
		>();
		filtered.forEach((item, flatIndex) => {
			const list = map.get(item.group) ?? [];
			list.push({ item, flatIndex });
			map.set(item.group, list);
		});
		return Array.from(map.entries());
	}, [filtered]);

	useEffect(() => {
		setActiveIndex(0);
	}, [query]);

	useEffect(() => {
		if (!open) return;
		const el = listRef.current?.querySelector<HTMLElement>(
			`[data-palette-index="${activeIndex}"]`,
		);
		el?.scrollIntoView({ block: "nearest" });
	}, [activeIndex, open]);

	function execute(item: PaletteItem | undefined) {
		if (!item) return;
		onOpenChange(false);
		requestAnimationFrame(() => item.run());
	}

	function handleKeyDown(e: React.KeyboardEvent) {
		if (filtered.length === 0) return;
		if (e.key === "ArrowDown") {
			e.preventDefault();
			setActiveIndex((i) => (i + 1) % filtered.length);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
		} else if (e.key === "Enter") {
			e.preventDefault();
			execute(filtered[activeIndex]);
		}
	}

	if (typeof document === "undefined") return null;

	const mod = getModKeyLabel();

	return createPortal(
		<AnimatePresence>
			{open ? (
				<div className="fixed inset-0 z-(--z-command) flex items-start justify-center px-4 pt-[12vh]">
					<motion.div
						aria-hidden="true"
						initial={{ opacity: 0 }}
						animate={{ opacity: 1 }}
						exit={{ opacity: 0 }}
						transition={{ duration: 0.16, ease: EASE_OUT }}
						onClick={() => onOpenChange(false)}
						className="fixed inset-0 bg-black/45 backdrop-blur-xs"
					/>

					<motion.div
						ref={panelRef}
						role="dialog"
						aria-modal="true"
						aria-label="指令面板"
						onKeyDown={handleKeyDown}
						initial={
							reduce ? { opacity: 0 } : { opacity: 0, y: -10, scale: 0.98 }
						}
						animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
						exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.98 }}
						transition={{ duration: 0.16, ease: EASE_OUT }}
						className="relative flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border-strong bg-popover shadow-[var(--shadow-dialog)]"
					>
						<div className="flex items-center gap-2.5 border-border border-b px-4 py-3">
							<Search className="size-4 shrink-0 text-muted-foreground" />
							<input
								ref={inputRef}
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								placeholder="输入指令、页面或节点分组名称…"
								aria-label="搜索指令"
								className="min-w-0 flex-1 bg-transparent text-foreground text-sm outline-none placeholder:text-muted-foreground"
							/>
							<Kbd>Esc</Kbd>
						</div>

						<div
							ref={listRef}
							role="listbox"
							aria-label="指令结果"
							className="min-h-0 flex-1 overflow-y-auto p-2"
						>
							{grouped.length === 0 ? (
								<div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
									<p className="font-medium text-foreground text-sm">
										未找到匹配“{query}”的指令或对象
									</p>
									<p className="text-muted-foreground text-xs">
										试试搜索页面名（如“流量”“分流”“审批”）、节点分组名或“主题”。
									</p>
								</div>
							) : (
								grouped.map(([group, entries]) => (
									<div key={group} className="mb-2 last:mb-0">
										<p className="px-2.5 py-1.5 font-medium text-[11px] text-muted-foreground">
											{group}
										</p>
										<div className="space-y-0.5">
											{entries.map(({ item, flatIndex }) => {
												const active = flatIndex === activeIndex;
												return (
													<button
														key={item.id}
														type="button"
														role="option"
														aria-selected={active}
														data-palette-index={flatIndex}
														onMouseEnter={() => setActiveIndex(flatIndex)}
														onClick={() => execute(item)}
														className={cn(
															"flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors",
															active
																? "bg-primary/10 text-foreground"
																: "text-foreground/85 hover:bg-muted/60",
														)}
													>
														<span
															className={cn(
																"grid size-7 shrink-0 place-items-center rounded-lg border",
																active
																	? "border-primary/30 bg-primary/10 text-primary"
																	: "border-border/60 bg-background/70 text-muted-foreground",
															)}
														>
															{item.icon}
														</span>
														<span className="min-w-0 flex-1">
															<span className="block truncate font-medium">
																{item.label}
															</span>
															{item.description ? (
																<span className="block truncate text-[11px] text-muted-foreground">
																	{item.description}
																</span>
															) : null}
														</span>
														{item.badge ? (
															<Badge tone="neutral" className="shrink-0">
																{item.badge}
															</Badge>
														) : null}
														{active ? (
															<ArrowRight className="size-3.5 shrink-0 text-primary" />
														) : null}
													</button>
												);
											})}
										</div>
									</div>
								))
							)}
						</div>

						<div className="flex flex-wrap items-center justify-between gap-2 border-border border-t bg-muted/30 px-4 py-2 text-[11px] text-muted-foreground">
							<div className="flex items-center gap-3">
								<span className="inline-flex items-center gap-1">
									<Kbd>↑</Kbd>
									<Kbd>↓</Kbd> 选择
								</span>
								<span className="inline-flex items-center gap-1">
									<Kbd>
										<CornerDownLeft className="size-2.5" />
									</Kbd>{" "}
									执行
								</span>
							</div>
							<span className="inline-flex items-center gap-1">
								<Kbd>{mod}</Kbd>
								<Kbd>K</Kbd> 随时唤起
							</span>
						</div>
					</motion.div>
				</div>
			) : null}
		</AnimatePresence>,
		document.body,
	);
}
