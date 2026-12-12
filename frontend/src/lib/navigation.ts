import {
	Activity,
	CalendarClock,
	Layers3,
	Radar,
	Route,
	Settings2,
	Share2,
	ShieldCheck,
	Users,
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
		id: "users",
		to: "/users",
		label: "用户管理",
		icon: Users,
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
	const match = (prefix: string) =>
		pathname === prefix || pathname.startsWith(`${prefix}/`);

	let id: (typeof WORKSPACE_NAV)[number]["id"] = "groups";
	if (match("/mihomo")) id = "mihomo";
	else if (match("/traffic")) id = "traffic";
	else if (match("/shares")) id = "shares";
	else if (match("/oversea-access")) id = "oversea-access";
	else if (match("/users")) id = "users";
	else if (match("/scheduler")) id = "scheduler";
	else if (match("/rules")) id = "rules";
	else if (match("/settings")) id = "settings";

	return WORKSPACE_NAV.find((item) => item.id === id) ?? WORKSPACE_NAV[0];
}
