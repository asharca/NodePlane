import { createFileRoute, Link } from "@tanstack/react-router";
import {
	Laptop,
	RefreshCw,
	SearchX,
	Shield,
	ShieldAlert,
	ShieldCheck,
	UserCheck,
	Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
	Page,
	PageHeader,
	Panel,
	SearchInput,
	StatusBadge,
} from "@/components/layout-primitives";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { RequestError } from "@/components/request-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import type { auth, gateway } from "@/lib/client.gen";
import { toast } from "@/lib/toast";
import {
	useAdminOverseasOverview,
	useAdminUpdateUserRole,
	useAdminUsers,
	useMe,
} from "@/queries";

export const Route = createFileRoute("/users")({
	component: UsersScreen,
});

function fmtDateTime(iso: string): string {
	if (!iso) return "—";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "—";
	return d.toLocaleString("zh-CN", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	});
}

export function UsersScreen() {
	const { data: me } = useMe();
	const usersQuery = useAdminUsers();
	const overviewQuery = useAdminOverseasOverview();
	const updateRoleMut = useAdminUpdateUserRole();

	const [roleFilter, setRoleFilter] = useState<"all" | "admin" | "user">("all");
	const [search, setSearch] = useState("");
	const [confirmTarget, setConfirmTarget] = useState<{
		user: auth.AdminUserItem;
		nextRole: "admin" | "user";
	} | null>(null);

	const data = usersQuery.data;
	const users = Array.isArray(data?.users) ? data.users : [];
	const totalCount = data?.total ?? users.length;
	const adminCount =
		data?.admin_count ?? users.filter((u) => u.role === "admin").length;
	const employeeCount = Math.max(0, totalCount - adminCount);

	const grantsByUser = useMemo(() => {
		const map = new Map<string, gateway.OverseaAccessGrant[]>();
		const grants = overviewQuery.data?.grants ?? [];
		for (const g of grants) {
			if (g.revoked || !g.user_id) continue;
			const list = map.get(g.user_id) ?? [];
			list.push(g);
			map.set(g.user_id, list);
		}
		return map;
	}, [overviewQuery.data?.grants]);

	const filteredUsers = useMemo(() => {
		const q = search.trim().toLowerCase();
		return users.filter((u) => {
			if (roleFilter === "admin" && u.role !== "admin") return false;
			if (roleFilter === "user" && u.role === "admin") return false;
			if (!q) return true;
			return `${u.display_name} ${u.username} ${u.email}`
				.toLowerCase()
				.includes(q);
		});
	}, [users, roleFilter, search]);

	function handleConfirmRoleChange() {
		if (!confirmTarget) return;
		const { user, nextRole } = confirmTarget;
		const label = user.display_name || user.username || user.email || user.id;
		updateRoleMut.mutate(
			{ id: user.id, role: nextRole },
			{
				onSuccess: () => {
					toast.success(
						nextRole === "admin"
							? `已将 ${label} 设为管理员（仍需按准入流程申请访问权限）`
							: `已将 ${label} 恢复为普通员工`,
					);
					setConfirmTarget(null);
				},
				onError: (err) => {
					toast.error(isApiError(err) ? err.message : "修改用户角色失败");
				},
			},
		);
	}

	return (
		<div className="h-full overflow-y-auto">
			<Page as="div" className="max-w-7xl pb-12">
				<PageHeader
					title="用户管理"
					description="管理已登录系统的成员账号与管理员权限。设为管理员后可进入管理后台与审批台，但不会自动开通海外节点或遵义服务器访问权限，仍需按准入流程申请。"
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<Link to="/oversea-access">
								<Button variant="outline" size="sm">
									<ShieldCheck className="size-3.5" />
									前往准入审批
								</Button>
							</Link>
							<Button
								variant="outline"
								size="sm"
								loading={usersQuery.isFetching}
								onClick={() => void usersQuery.refetch()}
							>
								<RefreshCw className="size-3.5" />
								刷新列表
							</Button>
						</div>
					}
				/>

				{/* KPI Summary */}
				<div className="mb-6 grid gap-3 sm:grid-cols-3">
					<button
						type="button"
						onClick={() => setRoleFilter("all")}
						className="text-left"
					>
						<Card
							size="compact"
							className="h-full gap-1.5 p-4 transition-colors hover:border-border-strong"
						>
							<span className="text-muted-foreground text-xs">
								系统总用户数
							</span>
							<p className="mt-1 font-semibold text-2xl tabular-nums">
								{totalCount}
							</p>
							<p className="text-muted-foreground text-xs">
								员工通过 SSO 首次登录后自动入库
							</p>
						</Card>
					</button>

					<button
						type="button"
						onClick={() => setRoleFilter("admin")}
						className="text-left"
					>
						<Card
							size="compact"
							className="h-full gap-1.5 p-4 transition-colors hover:border-border-strong"
						>
							<span className="text-muted-foreground text-xs">管理员人数</span>
							<p className="mt-1 font-semibold text-2xl text-primary tabular-nums">
								{adminCount}
							</p>
							<p className="text-muted-foreground text-xs">
								拥有后台管理与审批权限 · 上网同样需申请
							</p>
						</Card>
					</button>

					<button
						type="button"
						onClick={() => setRoleFilter("user")}
						className="text-left"
					>
						<Card
							size="compact"
							className="h-full gap-1.5 p-4 transition-colors hover:border-border-strong"
						>
							<span className="text-muted-foreground text-xs">普通员工</span>
							<p className="mt-1 font-semibold text-2xl tabular-nums">
								{employeeCount}
							</p>
							<p className="text-muted-foreground text-xs">
								仅访问员工自助门户与已获批设备开关
							</p>
						</Card>
					</button>
				</div>

				<Panel
					title="成员与权限列表"
					description="环境配置锁定的超级管理员不可在界面降级；手动授予的管理员在下次 SSO 登录时会自动保留管理员身份。"
				>
					<div className="space-y-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<Tabs
								value={roleFilter}
								onValueChange={(v) =>
									setRoleFilter(v as "all" | "admin" | "user")
								}
								variant="pill"
							>
								<TabsList aria-label="用户角色筛选">
									<TabsTrigger value="all">全部 ({totalCount})</TabsTrigger>
									<TabsTrigger value="admin">管理员 ({adminCount})</TabsTrigger>
									<TabsTrigger value="user">
										普通员工 ({employeeCount})
									</TabsTrigger>
								</TabsList>
							</Tabs>

							<SearchInput
								label="搜索用户"
								value={search}
								onChange={setSearch}
								onClear={() => setSearch("")}
								placeholder="搜索姓名、用户名或邮箱…"
								className="w-full sm:w-72"
							/>
						</div>

						{usersQuery.isLoading ? (
							<div className="space-y-2">
								<Skeleton className="h-16 w-full rounded-xl" />
								<Skeleton className="h-16 w-full rounded-xl" />
								<Skeleton className="h-16 w-full rounded-xl" />
							</div>
						) : usersQuery.isError ? (
							<RequestError
								compact
								title="加载用户列表失败"
								description="无法获取系统用户列表，请稍后重试。"
								onRetry={() => void usersQuery.refetch()}
								retrying={usersQuery.isFetching}
							/>
						) : users.length === 0 ? (
							<EmptyState
								icon={Users}
								title="暂无系统用户"
								description="成员通过人和 SSO 登录后会自动出现在此处。"
							/>
						) : filteredUsers.length === 0 ? (
							<EmptyState
								icon={SearchX}
								title="没有匹配的用户"
								action={
									<Button
										size="sm"
										variant="outline"
										onClick={() => {
											setSearch("");
											setRoleFilter("all");
										}}
									>
										重置筛选条件
									</Button>
								}
							/>
						) : (
							<div className="overflow-x-auto rounded-xl border border-border bg-background">
								<table className="w-full min-w-[820px] text-xs">
									<thead>
										<tr className="border-border border-b bg-muted/50 text-left text-muted-foreground">
											<th className="whitespace-nowrap px-3 py-2.5 font-medium">
												用户
											</th>
											<th className="whitespace-nowrap px-3 py-2.5 font-medium">
												账号 / 邮箱
											</th>
											<th className="whitespace-nowrap px-3 py-2.5 font-medium">
												登录方式
											</th>
											<th className="whitespace-nowrap px-3 py-2.5 font-medium">
												角色与授权来源
											</th>
											<th className="whitespace-nowrap px-3 py-2.5 font-medium">
												已授权机器
											</th>
											<th className="whitespace-nowrap px-3 py-2.5 font-medium">
												创建时间
											</th>
											<th className="whitespace-nowrap px-3 py-2.5 text-right font-medium">
												权限操作
											</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-border">
										{filteredUsers.map((u) => {
											const isSelf = me?.user_id === u.id;
											const isAdmin = u.role === "admin";
											const userGrants = grantsByUser.get(u.id) ?? [];
											const activeGrants = userGrants.filter(
												(g) =>
													(g.allow_oversea && g.enabled) ||
													(g.allow_zunyi_server && g.zunyi_server_enabled),
											);
											const cannotDemoteReason = isSelf
												? "当前登录账号不可自降级"
												: u.is_env_admin
													? "环境配置锁定超管"
													: adminCount <= 1
														? "至少保留一名管理员"
														: "";

											return (
												<tr
													key={u.id}
													className="transition-colors hover:bg-muted/35"
												>
													<td className="px-3 py-2.5">
														<div className="flex flex-wrap items-center gap-1.5">
															<span className="font-medium text-foreground">
																{u.display_name || u.username}
															</span>
															{isSelf && <Badge tone="info">当前登录</Badge>}
															{u.is_env_admin && (
																<Badge tone="warning">环境超管</Badge>
															)}
														</div>
													</td>
													<td className="px-3 py-2.5 text-muted-foreground">
														<div className="font-mono text-foreground">
															{u.username}
														</div>
														{u.email && u.email !== u.username && (
															<div className="text-[11px]">{u.email}</div>
														)}
													</td>
													<td className="whitespace-nowrap px-3 py-2.5">
														<Badge tone="neutral">
															{u.auth_provider === "oidc"
																? "人和 SSO"
																: "本地账号"}
														</Badge>
													</td>
													<td className="whitespace-nowrap px-3 py-2.5">
														<div className="flex flex-wrap items-center gap-1.5">
															{isAdmin ? (
																<StatusBadge tone="success" label="管理员" />
															) : (
																<StatusBadge tone="neutral" label="普通员工" />
															)}
															<span className="text-[11px] text-muted-foreground">
																{u.is_env_admin
																	? "环境配置"
																	: u.role_source === "manual"
																		? "手动授权"
																		: "默认"}
															</span>
														</div>
													</td>
													<td className="px-3 py-2.5">
														{userGrants.length === 0 ? (
															<span className="text-muted-foreground">
																未开通（需申请）
															</span>
														) : (
															<div className="space-y-0.5">
																<div className="flex items-center gap-1 font-medium text-foreground">
																	<Laptop className="size-3 text-muted-foreground" />
																	<span>
																		{userGrants.length} 台
																		{activeGrants.length > 0
																			? `（${activeGrants.length} 台开启）`
																			: "（当前关闭）"}
																	</span>
																</div>
																<div className="max-w-[220px] truncate font-mono text-[11px] text-muted-foreground">
																	{userGrants
																		.slice(0, 2)
																		.map((g) => g.device_ip)
																		.join(", ")}
																	{userGrants.length > 2
																		? ` +${userGrants.length - 2}`
																		: ""}
																</div>
															</div>
														)}
													</td>
													<td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground tabular-nums">
														{fmtDateTime(u.created_at)}
													</td>
													<td className="whitespace-nowrap px-3 py-2.5 text-right">
														{isAdmin ? (
															cannotDemoteReason ? (
																<span
																	className="text-[11px] text-muted-foreground"
																	title={cannotDemoteReason}
																>
																	{cannotDemoteReason}
																</span>
															) : (
																<Button
																	size="sm"
																	variant="outline"
																	className="text-danger"
																	onClick={() =>
																		setConfirmTarget({
																			user: u,
																			nextRole: "user",
																		})
																	}
																>
																	<ShieldAlert className="size-3.5" />
																	取消管理员
																</Button>
															)
														) : (
															<Button
																size="sm"
																variant="outline"
																onClick={() =>
																	setConfirmTarget({
																		user: u,
																		nextRole: "admin",
																	})
																}
															>
																<UserCheck className="size-3.5" />
																设为管理员
															</Button>
														)}
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						)}

						<p className="text-muted-foreground text-xs">
							提示：员工首次通过「人和
							SSO」登录后即会自动建立账号并展示在此表中。设为管理员后仅授予后台管理与准入审批权限，其办公设备仍需在「准入审批」或自助门户提交访问申请。
						</p>
					</div>
				</Panel>

				<Dialog
					open={confirmTarget !== null}
					onOpenChange={(open) => {
						if (!open) setConfirmTarget(null);
					}}
				>
					<DialogContent>
						<DialogTitle>
							{confirmTarget?.nextRole === "admin" ? (
								<span className="inline-flex items-center gap-2">
									<Shield className="size-4 text-primary" />
									确认设为管理员
								</span>
							) : (
								<span className="inline-flex items-center gap-2 text-danger">
									<ShieldAlert className="size-4" />
									确认取消管理员权限
								</span>
							)}
						</DialogTitle>
						<DialogDescription>
							{confirmTarget?.nextRole === "admin" ? (
								<>
									将{" "}
									<strong className="text-foreground">
										{confirmTarget.user.display_name ||
											confirmTarget.user.username}
									</strong>{" "}
									设为管理员后，该成员可进入管理后台及准入审批台（含审批申请、添加与管理机器）。管理员仍需通过「申请
									→ 审批」开通个人或名下机器的网络访问权限。
								</>
							) : (
								<>
									取消{" "}
									<strong className="text-foreground">
										{confirmTarget?.user.display_name ||
											confirmTarget?.user.username}
									</strong>{" "}
									的管理员权限后，该成员将立即降级为普通员工，仅可访问自助门户并开关已获批的个人设备。
								</>
							)}
						</DialogDescription>
						<DialogFooter className="mt-4">
							<Button
								type="button"
								variant="outline"
								onClick={() => setConfirmTarget(null)}
							>
								取消
							</Button>
							<Button
								type="button"
								variant={
									confirmTarget?.nextRole === "user" ? "destructive" : "default"
								}
								loading={updateRoleMut.isPending}
								onClick={handleConfirmRoleChange}
							>
								确认
								{confirmTarget?.nextRole === "admin" ? "设为管理员" : "降级"}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			</Page>
		</div>
	);
}
