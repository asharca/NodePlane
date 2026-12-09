import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	ArrowRight,
	BookOpen,
	CalendarClock,
	Eye,
	EyeOff,
	KeyRound,
	Layers3,
	Moon,
	Radar,
	Sun,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/layout-primitives";
import {
	Alert,
	AlertContent,
	AlertDescription,
	AlertIcon,
} from "@/components/motion/alert";
import { NodePlaneBrand } from "@/components/nodeplane-brand";
import { Button } from "@/components/ui/button";
import { setToken } from "@/lib/auth";
import { isApiError } from "@/lib/client";
import { useTheme } from "@/lib/theme";
import {
	useAuthConfig,
	useExchangeOIDC,
	useLogin,
	useRegister,
} from "@/queries";

export const Route = createFileRoute("/login")({ component: LoginPage });

const OIDC_ERROR_MESSAGES: Record<string, string> = {
	forbidden: "该账号不在管理员白名单内，或员工自助门户尚未开启。",
	sso_denied: "SSO 登录已取消或被拒绝。",
	state_expired: "登录会话已过期，请重新发起 SSO 登录。",
	provider_unavailable: "无法连接 SSO 服务，请稍后重试。",
	exchange_failed: "SSO 授权码兑换失败，请重试。",
};

function LoginPage() {
	const navigate = useNavigate();
	const { theme, toggle } = useTheme();
	const authConfigQuery = useAuthConfig();
	const exchangeMut = useExchangeOIDC();
	const loginMut = useLogin();
	const registerMut = useRegister();

	const [mode, setMode] = useState<"login" | "register">("login");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [showPassword, setShowPassword] = useState(false);
	const [remember, setRemember] = useState(true);
	const [inviteCode, setInviteCode] = useState("");
	const [error, setError] = useState<string | null>(null);
	const handledTicketRef = useRef(false);

	const oidcEnabled = authConfigQuery.data?.oidc_enabled ?? false;
	const providerName = authConfigQuery.data?.provider_name || "人和 SSO";
	const allowPasswordLogin = authConfigQuery.data?.allow_password_login ?? true;
	const allowRegistration = authConfigQuery.data?.allow_registration ?? false;
	const allowEmployeePortal =
		authConfigQuery.data?.allow_employee_portal ?? false;
	const pending =
		loginMut.isPending || registerMut.isPending || exchangeMut.isPending;

	useEffect(() => {
		if (typeof window === "undefined" || handledTicketRef.current) return;
		const params = new URLSearchParams(window.location.search);
		const oidcError = params.get("oidc_error");
		if (oidcError) {
			setError(
				OIDC_ERROR_MESSAGES[oidcError] ?? `SSO 登录失败 (${oidcError})`,
			);
			window.history.replaceState({}, "", "/login");
			return;
		}
		const ticket = params.get("oidc_ticket");
		if (ticket) {
			handledTicketRef.current = true;
			window.history.replaceState({}, "", "/login");
			exchangeMut.mutate(
				{ ticket, remember: true },
				{
					onSuccess: (resp) => {
						setToken(resp.token, true);
						void navigate({
							to: resp.role === "admin" ? "/" : "/portal",
						});
					},
					onError: (err) => {
						setError(
							isApiError(err) ? err.message : "SSO 登录票据校验失败，请重试。",
						);
					},
				},
			);
		}
	}, [exchangeMut, navigate]);

	function submit(event: FormEvent) {
		event.preventDefault();
		if (
			pending ||
			!username.trim() ||
			!password ||
			(mode === "register" && !inviteCode.trim())
		)
			return;
		setError(null);
		const onError = (err: unknown) =>
			setError(
				isApiError(err)
					? err.message
					: mode === "login"
						? "登录失败，请稍后重试。"
						: "创建账号失败，请稍后重试。",
			);
		if (mode === "login")
			loginMut.mutate(
				{ username: username.trim(), password, remember },
				{
					onSuccess: (response) => {
						setToken(response.token, remember);
						void navigate({
							to: response.role === "admin" ? "/" : "/portal",
						});
					},
					onError,
				},
			);
		else
			registerMut.mutate(
				{ username: username.trim(), password, invite_code: inviteCode.trim() },
				{
					onSuccess: () => {
						toast.success("账号已创建，请登录");
						setMode("login");
						setPassword("");
					},
					onError,
				},
			);
	}

	return (
		<main className="flex min-h-dvh w-full flex-col bg-[var(--workspace-shell-background)]">
			<header className="flex items-center justify-between px-6 py-5 sm:px-10">
				<NodePlaneBrand />
				<div className="flex items-center gap-2">
					<a href="/docs/">
						<Button variant="ghost" size="sm">
							<BookOpen className="size-4" />
							使用文档
						</Button>
					</a>
					<Button
						variant="ghost"
						size="icon"
						aria-label={
							theme === "dark" ? "切换为浅色模式" : "切换为深色模式"
						}
						onClick={toggle}
					>
						{theme === "dark" ? <Sun /> : <Moon />}
					</Button>
				</div>
			</header>
			<div className="mx-auto grid w-full max-w-6xl flex-1 items-center gap-12 px-5 py-8 sm:px-10 lg:grid-cols-2 lg:gap-20">
				<section className="hidden py-10 lg:block">
					<p className="mb-5 text-xs font-semibold uppercase tracking-[0.2em] text-primary">
						NodePlane 工作台
					</p>
					<h1 className="max-w-lg text-5xl font-semibold leading-[1.16] tracking-[-0.03em]">
						办公网络全景
						<br />
						<span className="text-primary">尽在掌控。</span>
					</h1>
					<p className="mt-6 max-w-md text-base leading-8 text-muted-foreground">
						将节点订阅、测速质量门控、Mihomo 实时分流与全网流量分析统一在同一个控制台中管理。
					</p>
					<div className="mt-10 space-y-6">
						{[
							{
								icon: Layers3,
								title: "节点分组与测速准入",
								text: "集中管理远程订阅，通过多站点延迟与吞吐测速自动筛选可用节点。",
							},
							{
								icon: Radar,
								title: "Mihomo 控制与住宅隔离",
								text: "实时切换策略组、刷新节点提供者，并严格审计 Claude 住宅出口隔离。",
							},
							{
								icon: CalendarClock,
								title: "流量画像与定时调度",
								text: "按用户与设备统计实时访问网站，定时自动检测并幂等同步至网关。",
							},
						].map(({ icon: Icon, title, text }) => (
							<div key={title} className="flex items-start gap-4">
								<span
									aria-hidden="true"
									className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-background"
								>
									<Icon className="size-5 text-primary" />
								</span>
								<div>
									<h2 className="text-sm font-medium">{title}</h2>
									<p className="mt-1 text-sm leading-6 text-muted-foreground">
										{text}
									</p>
								</div>
							</div>
						))}
					</div>
				</section>
				<Card className="mx-auto w-full max-w-md p-6 shadow-[var(--shadow-popover)] sm:p-8">
					<div className="flex items-center justify-between gap-2">
						<h2 className="text-2xl font-semibold tracking-tight">
							{mode === "login" ? "欢迎回来" : "创建账号"}
						</h2>
						{oidcEnabled && mode === "login" && (
							<StatusBadge tone="success" label="SSO 就绪" />
						)}
					</div>
					<p className="mt-2 text-sm leading-6 text-muted-foreground">
						{mode === "login"
							? allowEmployeePortal
								? "使用公司统一 SSO 登录，前往自助门户管理本机权限或进入管理控制台。"
								: "请使用管理员账号凭据登录管理控制台。"
							: "请输入管理员提供的邀请码以注册账号。"}
					</p>

					{error && (
						<Alert variant="destructive" className="mt-5">
							<AlertIcon />
							<AlertContent>
								<AlertDescription>{error}</AlertDescription>
							</AlertContent>
						</Alert>
					)}

					{oidcEnabled && mode === "login" && (
						<div className="mt-6 space-y-3">
							<Button
								type="button"
								size="lg"
								className="w-full"
								loading={exchangeMut.isPending}
								disabled={pending}
								onClick={() => {
									window.location.href = "/api/auth/oidc/start";
								}}
							>
								<KeyRound className="size-4" />
								{allowEmployeePortal
									? `使用 ${providerName} 登录`
									: `使用 ${providerName} 管理员登录`}
							</Button>
							{allowPasswordLogin && (
								<div className="relative py-2">
									<div className="absolute inset-0 flex items-center">
										<span className="w-full border-t border-border" />
									</div>
									<div className="relative flex justify-center text-xs uppercase">
										<span className="bg-card px-2 text-muted-foreground">
											或使用本地密码
										</span>
									</div>
								</div>
							)}
						</div>
					)}

					{allowPasswordLogin && (
						<form
							onSubmit={submit}
							aria-busy={pending}
							className={oidcEnabled && mode === "login" ? "space-y-5" : "mt-7 space-y-5"}
						>
							<Input
								label="用户名"
								name="username"
								value={username}
								autoComplete="username"
								required
								disabled={pending}
								placeholder="请输入用户名"
								onChange={(e) => setUsername(e.target.value)}
							/>
							<div className="relative">
								<Input
									label="密码"
									name="password"
									type={showPassword ? "text" : "password"}
									value={password}
									autoComplete={
										mode === "login" ? "current-password" : "new-password"
									}
									required
									disabled={pending}
									placeholder="请输入密码"
									className="pr-12"
									onChange={(e) => setPassword(e.target.value)}
								/>
								<button
									type="button"
									aria-label={showPassword ? "隐藏密码" : "显示密码"}
									aria-pressed={showPassword}
									onClick={() => setShowPassword((value) => !value)}
									className="absolute top-8 right-1.5 grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted"
								>
									{showPassword ? (
										<EyeOff className="size-4" />
									) : (
										<Eye className="size-4" />
									)}
								</button>
							</div>
							{mode === "register" && allowRegistration && (
								<Input
									label="邀请码"
									name="invite-code"
									value={inviteCode}
									required
									disabled={pending}
									autoComplete="off"
									description="请向工作区管理员获取注册邀请码。"
									onChange={(e) => setInviteCode(e.target.value)}
								/>
							)}
							{mode === "login" && (
								<Checkbox
									label="保持登录状态"
									checked={remember}
									disabled={pending}
									onCheckedChange={(checked) => setRemember(checked)}
								/>
							)}
							<Button
								type="submit"
								size="lg"
								variant={oidcEnabled && mode === "login" ? "outline" : "default"}
								className="w-full"
								loading={loginMut.isPending || registerMut.isPending}
								disabled={
									!username.trim() ||
									!password ||
									(mode === "register" && !inviteCode.trim())
								}
							>
								{mode === "login" ? "登录" : "创建账号"}
								<ArrowRight className="size-4" />
							</Button>
						</form>
					)}

					{allowRegistration && (
						<div className="mt-6 border-t border-border pt-5 text-center">
							<Button
								variant="link"
								className="h-auto w-full whitespace-normal text-xs leading-5"
								disabled={pending}
								onClick={() => {
									setMode(mode === "login" ? "register" : "login");
									setError(null);
									setShowPassword(false);
								}}
							>
								{mode === "login"
									? "已有邀请码？注册账号"
									: "已有账号？返回登录"}
							</Button>
						</div>
					)}
				</Card>
			</div>
			<footer className="px-5 py-6 text-center text-xs text-muted-foreground">
				NodePlane · 办公网络统一控制面板
			</footer>
		</main>
	);
}
