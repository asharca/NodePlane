import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
	BookOpen,
	ChevronRight,
	ExternalLink,
	LogOut,
	Menu,
	Network,
	Search,
	Settings2,
	UserRound,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { CommandPalette } from "@/components/command-palette";
import { useAnimatedSidebar } from "@/components/motion/animated-sidebar";
import { ThemeToggle } from "@/components/motion/theme-toggle";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { WorkspaceSidebar } from "@/components/workspace/workspace-sidebar";
import { WorkspaceSidebarShell } from "@/components/workspace/workspace-sidebar-shell";
import { clearToken } from "@/lib/auth";
import { client } from "@/lib/client";
import { EASE_OUT } from "@/lib/ease";
import { groupDisplayName } from "@/lib/group-view";
import { getWorkspacePage, WORKSPACE_NAV } from "@/lib/navigation";
import { getModKeyLabel } from "@/lib/shortcuts";
import {
	useAdminOverseasOverview,
	useAuthConfig,
	useGatewayConfig,
	useGatewayStatus,
	useLatestJobs,
	useMe,
	useSubscriptions,
} from "@/queries";

const SIDEBAR_KEY = "nodeplane:sidebar-collapsed";

const SETTINGS_SUB_LABELS: Record<string, string> = {
	"/settings/general": "常规设置",
	"/settings/gateway": "Mihomo 网关",
	"/settings/notify": "通知渠道",
	"/settings/export": "导出接口",
	"/settings/export-tags": "导出标签",
	"/settings/account": "账号安全",
};

function SidebarFooterLinks({ celerityUrl }: { celerityUrl: string }) {
	const { open, isMobile } = useAnimatedSidebar();
	const compact = !open && !isMobile;

	if (compact) {
		return (
			<div className="flex flex-col items-center gap-1.5">
				<a
					href="/docs/"
					title="使用文档"
					aria-label="使用文档"
					className="grid size-9 place-items-center rounded-lg border border-border/60 bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
				>
					<BookOpen className="size-4" />
				</a>
				{celerityUrl && (
					<a
						href={celerityUrl}
						target="_blank"
						rel="noreferrer"
						title="Celerity 面板"
						aria-label="Celerity 面板"
						className="grid size-9 place-items-center rounded-lg border border-border/60 bg-background/60 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
					>
						<ExternalLink className="size-4" />
					</a>
				)}
			</div>
		);
	}

	return (
		<div className="space-y-1.5">
			<a
				href="/docs/"
				className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/60 px-3 py-2 font-medium text-foreground text-xs transition-colors hover:bg-background"
			>
				<span className="truncate">使用文档</span>
				<BookOpen className="size-3.5 shrink-0 text-muted-foreground" />
			</a>
			{celerityUrl && (
				<a
					href={celerityUrl}
					target="_blank"
					rel="noreferrer"
					className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/60 px-3 py-2 font-medium text-foreground text-xs transition-colors hover:bg-background"
				>
					<span className="truncate">Celerity 面板</span>
					<ExternalLink className="size-3.5 shrink-0 text-muted-foreground" />
				</a>
			)}
		</div>
	);
}

export function AppShell({ children }: { children: ReactNode }) {
	const location = useRouterState({
		select: (state) => state.location,
	});
	const pathname = location.pathname;
	const searchSubId =
		typeof (location.search as Record<string, unknown> | undefined)?.sub ===
		"string"
			? ((location.search as Record<string, string>).sub ?? null)
			: null;

	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const reduce = useReducedMotion();

	const { data: me } = useMe();
	const { data: authConfig } = useAuthConfig();
	const { data: gatewayConfigResp } = useGatewayConfig();
	const subsQuery = useSubscriptions();
	const latestJobsQuery = useLatestJobs();
	const overseaOverviewQuery = useAdminOverseasOverview();
	const gatewayStatusQuery = useGatewayStatus(15_000);

	const [collapsed, setCollapsed] = useState(false);
	const [mobileOpen, setMobileOpen] = useState(false);
	const [paletteOpen, setPaletteOpen] = useState(false);

	const page = getWorkspacePage(pathname);
	const username = me?.display_name || me?.username || "当前账号";
	const celerityUrl = gatewayConfigResp?.config.celerity_panel_url ?? "";
	const modKey = getModKeyLabel();

	// Context-aware live status badges for sidebar
	const runningChecksCount = useMemo(() => {
		const jobs = latestJobsQuery.data?.jobs ?? {};
		return Object.values(jobs).filter(
			(j) => j.status === "running" || j.status === "queued",
		).length;
	}, [latestJobsQuery.data]);

	const pendingOverseaCount =
		overseaOverviewQuery.data?.stats?.pending_count ?? 0;

	const mihomoAlert = useMemo(() => {
		const st = gatewayStatusQuery.data;
		if (!st) return false;
		if (!st.mihomo_reachable) return true;
		if (st.claude_audit && !st.claude_audit.compliant) return true;
		return false;
	}, [gatewayStatusQuery.data]);

	// Dynamic sub-context for breadcrumb
	const activeSub = useMemo(() => {
		if (page.id !== "groups" || !searchSubId) return null;
		return (
			(subsQuery.data?.subscriptions ?? []).find((s) => s.id === searchSubId) ??
			null
		);
	}, [page.id, searchSubId, subsQuery.data]);

	const settingsSubLabel = SETTINGS_SUB_LABELS[pathname] ?? null;

	const navigationGroups = useMemo(
		() => [
			{
				id: "workspace",
				title: "工作区",
				items: WORKSPACE_NAV.map(({ id, label, icon: Icon }) => {
					let badge: ReactNode;
					let compactDotClass = "";
					if (id === "oversea-access" && pendingOverseaCount > 0) {
						compactDotClass = "bg-warning";
						badge = (
							<span
								className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 font-mono font-semibold text-[10px] text-black tabular-nums"
								title={`${pendingOverseaCount} 条待审批申请`}
							>
								{pendingOverseaCount}
							</span>
						);
					} else if (id === "groups" && runningChecksCount > 0) {
						compactDotClass = "bg-primary";
						badge = (
							<span
								className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary/15 px-1 font-mono font-semibold text-[10px] text-primary tabular-nums"
								title={`${runningChecksCount} 个分组正在检测`}
							>
								{runningChecksCount}
							</span>
						);
					} else if (id === "mihomo" && mihomoAlert) {
						compactDotClass = "bg-danger";
						badge = (
							<span
								className="inline-block size-2 rounded-full bg-danger"
								title="Mihomo 不可达或隔离审计存在异常"
							/>
						);
					}
					return {
						id,
						label,
						icon: (
							<span className="relative inline-flex items-center justify-center">
								<Icon />
								{collapsed && compactDotClass ? (
									<span
										aria-hidden="true"
										className={`absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-muted ${compactDotClass}`}
									/>
								) : null}
							</span>
						),
						badge,
					};
				}),
			},
		],
		[pendingOverseaCount, runningChecksCount, mihomoAlert, collapsed],
	);

	useEffect(() => {
		try {
			const saved = window.localStorage.getItem(SIDEBAR_KEY);
			setCollapsed(
				saved === null ? window.innerWidth < 1180 : saved === "true",
			);
		} catch {
			setCollapsed(window.innerWidth < 1180);
		}
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: close navigation after route changes
	useEffect(() => {
		setMobileOpen(false);
	}, [pathname]);

	const changeCollapsed = useCallback((value: boolean) => {
		setCollapsed(value);
		try {
			window.localStorage.setItem(SIDEBAR_KEY, String(value));
		} catch {
			/* Storage is optional. */
		}
	}, []);

	// Global Cmd/Ctrl+K command palette shortcut only
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing) return;
			const hasMod = event.metaKey || event.ctrlKey;
			if (
				hasMod &&
				!event.shiftKey &&
				!event.altKey &&
				event.key.toLowerCase() === "k"
			) {
				event.preventDefault();
				setPaletteOpen((open) => !open);
			}
		};

		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	async function logout() {
		let logoutUrl = "";
		if (authConfig?.oidc_enabled && typeof window !== "undefined") {
			try {
				const res = await client.auth.GetLogoutURL({
					Origin: window.location.origin,
				});
				logoutUrl = res.logout_url || "";
			} catch {
				// Best-effort RP logout redirect; always clear local session.
			}
		}
		clearToken();
		queryClient.clear();
		if (logoutUrl) {
			window.location.href = logoutUrl;
			return;
		}
		void navigate({ to: "/login" });
	}

	return (
		<>
			<a href="#main-content" className="skip-link">
				跳转到正文
			</a>
			<WorkspaceSidebarShell
				className="h-dvh"
				scroll="none"
				open={!collapsed}
				onOpenChange={(open) => changeCollapsed(!open)}
				openMobile={mobileOpen}
				onOpenMobileChange={setMobileOpen}
				sidebar={
					<WorkspaceSidebar
						title="NodePlane"
						logo={
							<span
								aria-hidden="true"
								className="grid size-7 shrink-0 place-items-center rounded-lg border border-primary/20 bg-primary/10 text-primary"
							>
								<Network className="size-4" strokeWidth={1.9} />
							</span>
						}
						groups={navigationGroups}
						activeId={page.id}
						onSelect={(id) => {
							const target = WORKSPACE_NAV.find((item) => item.id === id);
							if (target) void navigate({ to: target.to });
						}}
						footer={<SidebarFooterLinks celerityUrl={celerityUrl} />}
					/>
				}
				header={
					<header className="flex h-13 min-w-0 items-center justify-between gap-2 border-border/70 border-b px-3 sm:h-14 sm:gap-3 sm:px-5">
						<div className="flex min-w-0 items-center gap-2">
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="打开导航菜单"
								aria-expanded={mobileOpen}
								onClick={() => setMobileOpen(true)}
								className="shrink-0 md:hidden"
							>
								<Menu className="size-4" />
							</Button>
							<nav
								aria-label="面包屑导航"
								className="flex min-w-0 items-center gap-1.5 text-xs"
							>
								<Link
									to="/"
									className="hidden shrink-0 text-muted-foreground transition-colors hover:text-foreground sm:inline"
								>
									工作区
								</Link>
								<ChevronRight
									aria-hidden="true"
									className="hidden size-3.5 shrink-0 text-muted-foreground/60 sm:block"
								/>
								{activeSub ? (
									<>
										<Link
											to="/"
											className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
										>
											{page.label}
										</Link>
										<ChevronRight
											aria-hidden="true"
											className="size-3.5 shrink-0 text-muted-foreground/60"
										/>
										<span
											aria-current="page"
											className="truncate font-medium text-foreground"
										>
											{groupDisplayName(activeSub)}
										</span>
									</>
								) : settingsSubLabel ? (
									<>
										<Link
											to="/settings/general"
											className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
										>
											{page.label}
										</Link>
										<ChevronRight
											aria-hidden="true"
											className="size-3.5 shrink-0 text-muted-foreground/60"
										/>
										<span
											aria-current="page"
											className="truncate font-medium text-foreground"
										>
											{settingsSubLabel}
										</span>
									</>
								) : (
									<span aria-current="page" className="truncate font-medium">
										{page.label}
									</span>
								)}
							</nav>
						</div>

						<div className="flex shrink-0 items-center gap-1.5">
							<button
								type="button"
								onClick={() => setPaletteOpen(true)}
								aria-label="打开指令面板"
								className="inline-flex h-8 items-center gap-2 rounded-lg border border-border-strong/75 bg-muted/50 px-2.5 text-muted-foreground text-xs transition-colors hover:border-border-strong hover:bg-muted hover:text-foreground sm:h-9 sm:w-52 sm:justify-between sm:px-3"
							>
								<span className="inline-flex items-center gap-1.5 truncate">
									<Search className="size-3.5 shrink-0" />
									<span className="hidden truncate sm:inline">
										搜索或执行指令…
									</span>
								</span>
								<span className="hidden shrink-0 items-center gap-0.5 sm:inline-flex">
									<Kbd>{modKey}</Kbd>
									<Kbd>K</Kbd>
								</span>
							</button>

							<ThemeToggle variant="rectangle" />

							<DropdownMenu>
								<DropdownMenuTrigger
									aria-label="账号菜单"
									className="grid size-9 place-items-center rounded-lg border border-border-strong/75 bg-muted/60 font-semibold text-xs outline-none transition-colors hover:border-border-strong hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/25"
								>
									{me ? (
										username.slice(0, 1).toUpperCase()
									) : (
										<UserRound className="size-4" />
									)}
								</DropdownMenuTrigger>
								<DropdownMenuContent
									align="end"
									className="w-56 rounded-xl p-1.5"
								>
									<div className="mb-1 border-border border-b px-2 py-2.5">
										<p className="text-muted-foreground text-xs">
											当前登录 · 管理员
										</p>
										<p className="mt-1 truncate font-medium text-sm">
											{username}
										</p>
									</div>
									<DropdownMenuItem
										onClick={() => void navigate({ to: "/settings/account" })}
									>
										<Settings2 className="size-4" />
										账号设置
									</DropdownMenuItem>
									<DropdownMenuItem onClick={logout}>
										<LogOut className="size-4" />
										退出登录
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					</header>
				}
			>
				<main
					id="main-content"
					tabIndex={-1}
					className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden outline-none"
				>
					<motion.div
						key={page.id}
						initial={reduce ? false : { opacity: 0, y: 4 }}
						animate={{ opacity: 1, y: 0 }}
						transition={{ duration: 0.16, ease: EASE_OUT }}
						className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
					>
						{children}
					</motion.div>
				</main>
			</WorkspaceSidebarShell>

			<CommandPalette
				open={paletteOpen}
				onOpenChange={setPaletteOpen}
				onToggleSidebar={() => changeCollapsed(!collapsed)}
				currentPageLabel={page.label}
			/>
		</>
	);
}
