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
import { toast } from "sonner";
import { Card } from "@/components/asharca/card";
import { Checkbox } from "@/components/asharca/checkbox";
import { Input } from "@/components/asharca/input";
import { StatusBadge } from "@/components/asharca/status-badge";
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
						? "Unable to sign in. Please try again."
						: "Unable to create your account. Please try again.",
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
						toast.success("Account created — please sign in");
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
					<Link to="/docs" search={{ topic: "overview" }}>
						<Button variant="ghost" size="sm">
							<BookOpen className="size-4" />
							使用文档
						</Button>
					</Link>
					<Button
						variant="ghost"
						size="icon"
						aria-label={
							theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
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
						The NodePlane workspace
					</p>
					<h1 className="max-w-lg text-5xl font-semibold leading-[1.12] tracking-[-0.04em]">
						A clearer view of
						<br />
						<span className="text-primary">your network.</span>
					</h1>
					<p className="mt-6 max-w-md text-base leading-8 text-muted-foreground">
						Unified subscriptions, quality-gated exports, Mihomo live control and
						traffic analytics in one admin workspace.
					</p>
					<div className="mt-10 space-y-6">
						{[
							{
								icon: Layers3,
								title: "One place for every node",
								text: "Organize remote subscriptions and enforce quality gates.",
							},
							{
								icon: Radar,
								title: "Mihomo control & isolation",
								text: "Switch groups, refresh providers and audit Claude residential isolation.",
							},
							{
								icon: CalendarClock,
								title: "Traffic & automation",
								text: "Schedule repeat checks, auto-sync Mihomo and inspect traffic trends.",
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
							{mode === "login" ? "Welcome back" : "Create your account"}
						</h2>
						{oidcEnabled && mode === "login" && (
							<StatusBadge tone="success" label="SSO 就绪" />
						)}
					</div>
					<p className="mt-2 text-sm leading-6 text-muted-foreground">
						{mode === "login"
							? allowEmployeePortal
								? "Sign in with company SSO to manage your device or admin workspace."
								: "Sign in with administrator credentials to continue."
							: "Use your invitation to join NodePlane."}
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
								label="Username"
								name="username"
								value={username}
								autoComplete="username"
								required
								disabled={pending}
								placeholder="Enter your username"
								onChange={(event) => setUsername(event.target.value)}
							/>
							<div className="relative">
								<Input
									label="Password"
									name="password"
									type={showPassword ? "text" : "password"}
									value={password}
									autoComplete={
										mode === "login" ? "current-password" : "new-password"
									}
									required
									disabled={pending}
									placeholder="Enter your password"
									className="pr-12"
									onChange={(event) => setPassword(event.target.value)}
								/>
								<button
									type="button"
									aria-label={showPassword ? "Hide password" : "Show password"}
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
									label="Invite code"
									name="invite-code"
									value={inviteCode}
									required
									disabled={pending}
									autoComplete="off"
									description="An invitation from your workspace administrator."
									onChange={(event) => setInviteCode(event.target.value)}
								/>
							)}
							{mode === "login" && (
								<Checkbox
									label="Remember me"
									checked={remember}
									disabled={pending}
									onChange={(event) => setRemember(event.target.checked)}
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
								{mode === "login" ? "Sign in" : "Create account"}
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
									? "Have an invitation? Create an account"
									: "Already have an account? Sign in"}
							</Button>
						</div>
					)}
				</Card>
			</div>
			<footer className="px-5 py-6 text-center text-xs text-muted-foreground">
				NodePlane · Your network, in focus.
			</footer>
		</main>
	);
}
