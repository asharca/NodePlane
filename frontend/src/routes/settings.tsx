import {
	createFileRoute,
	Link,
	Outlet,
	useRouterState,
} from "@tanstack/react-router";
import {
	Bell,
	Download,
	Route as RouteIcon,
	Settings2,
	Tags,
	UserRound,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { Page, PageHeader } from "@/components/layout-primitives";
import { SPRING_LAYOUT } from "@/lib/ease";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/settings")({
	component: SettingsLayout,
});

const TABS = [
	{ to: "/settings/general" as const, label: "常规设置", icon: Settings2 },
	{ to: "/settings/gateway" as const, label: "Mihomo 网关", icon: RouteIcon },
	{ to: "/settings/notify" as const, label: "通知渠道", icon: Bell },
	{ to: "/settings/export" as const, label: "导出接口", icon: Download },
	{ to: "/settings/export-tags" as const, label: "导出标签", icon: Tags },
	{ to: "/settings/account" as const, label: "账号安全", icon: UserRound },
];

function SettingsLayout() {
	const pathname = useRouterState({
		select: (state) => state.location.pathname,
	});
	const reduce = useReducedMotion();

	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-6xl overflow-visible pb-10">
				<PageHeader
					title="系统设置"
					description="管理默认测速参数、通知推送渠道、订阅导出格式及网关与账号配置。"
				/>
				<div className="grid min-w-0 items-start gap-6 lg:grid-cols-[200px_minmax(0,1fr)]">
					<nav
						aria-label="设置分类"
						className="scrollbar-hide flex gap-1 overflow-x-auto rounded-xl border border-border/60 bg-muted/50 p-1.5 lg:sticky lg:top-4 lg:flex-col lg:p-2"
					>
						{TABS.map(({ to, label, icon: Icon }) => {
							const active = pathname === to;
							return (
								<Link
									key={to}
									to={to}
									aria-current={active ? "page" : undefined}
									className={cn(
										"relative flex min-h-9 shrink-0 items-center gap-2.5 rounded-lg px-3 font-medium text-sm transition-colors",
										active
											? "text-foreground"
											: "text-muted-foreground hover:bg-background/60 hover:text-foreground",
									)}
								>
									{active ? (
										<motion.span
											layoutId="settings-tab-indicator"
											transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
											aria-hidden="true"
											className="absolute inset-0 rounded-lg bg-background shadow-xs"
										/>
									) : null}
									<Icon aria-hidden="true" className="relative z-10 size-4" />
									<span className="relative z-10">{label}</span>
								</Link>
							);
						})}
					</nav>
					<div className="settings-content min-w-0 rounded-2xl border border-border bg-background p-4 sm:p-6">
						<Outlet />
					</div>
				</div>
			</Page>
		</div>
	);
}
