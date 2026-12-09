import {
	Activity,
	CalendarClock,
	Layers3,
	Radar,
	Route,
	Settings2,
	Share2,
	ShieldCheck,
} from "lucide-react";

export const WORKSPACE_NAV = [
	{ id: "groups", to: "/", label: "节点分组", icon: Layers3 },
	{ id: "mihomo", to: "/mihomo", label: "Mihomo 分流", icon: Route },
	{ id: "traffic", to: "/traffic", label: "流量分析", icon: Activity },
	{ id: "shares", to: "/shares", label: "用户节点", icon: Share2 },
	{
		id: "oversea-access",
		to: "/oversea-access",
		label: "准入审批",
		icon: ShieldCheck,
	},
	{
		id: "scheduler",
		to: "/scheduler",
		label: "定时检测",
		icon: CalendarClock,
	},
	{ id: "rules", to: "/rules", label: "平台规则", icon: Radar },
	{
		id: "settings",
		to: "/settings/general",
		label: "系统设置",
		icon: Settings2,
	},
] as const;

export function getWorkspacePage(pathname: string) {
	if (pathname === "/mihomo" || pathname.startsWith("/mihomo/"))
		return WORKSPACE_NAV[1];
	if (pathname === "/traffic" || pathname.startsWith("/traffic/"))
		return WORKSPACE_NAV[2];
	if (pathname === "/shares" || pathname.startsWith("/shares/"))
		return WORKSPACE_NAV[3];
	if (
		pathname === "/oversea-access" ||
		pathname.startsWith("/oversea-access/")
	)
		return WORKSPACE_NAV[4];
	if (pathname === "/scheduler" || pathname.startsWith("/scheduler/"))
		return WORKSPACE_NAV[5];
	if (pathname === "/rules" || pathname.startsWith("/rules/"))
		return WORKSPACE_NAV[6];
	if (pathname === "/settings" || pathname.startsWith("/settings/"))
		return WORKSPACE_NAV[7];
	return WORKSPACE_NAV[0];
}
