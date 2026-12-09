import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { Bell, Download, Route as RouteIcon, Settings2, Tags, UserRound } from "lucide-react";
import { Page, PageHeader } from "@/components/layout-primitives";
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
	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-6xl pb-10">
				<PageHeader
					title="系统设置"
					description="管理默认测速参数、通知推送渠道、订阅导出格式及网关与账号配置。"
				/>
				<div className="grid min-w-0 items-start gap-6 lg:grid-cols-[200px_minmax(0,1fr)]">
					<nav
						aria-label="设置分类"
						className="flex gap-1 overflow-x-auto rounded-2xl bg-muted/50 p-2 lg:sticky lg:top-0 lg:flex-col"
					>
						{TABS.map(({ to, label, icon: Icon }) => (
							<Link
								key={to}
								to={to}
								activeProps={{
									className: "bg-background text-foreground shadow-xs",
									"aria-current": "page",
								}}
								inactiveProps={{
									className:
										"text-muted-foreground hover:bg-background/60 hover:text-foreground",
								}}
								className="flex min-h-10 shrink-0 items-center gap-2.5 rounded-xl px-3 text-sm font-medium transition-colors"
							>
								<Icon aria-hidden="true" className="size-4" />
								{label}
							</Link>
						))}
					</nav>
					<div className="settings-content min-w-0 rounded-2xl border border-border bg-background p-4 sm:p-6">
						<Outlet />
					</div>
				</div>
			</Page>
		</div>
	);
}
