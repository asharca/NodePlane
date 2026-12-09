/// <reference types="vite/client" />
import {
	MutationCache,
	QueryCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	HeadContent,
	Outlet,
	redirect,
	Scripts,
	useNavigate,
	useRouterState,
} from "@tanstack/react-router";
import { ThemeProvider } from "next-themes";
import { type ReactNode, useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { NodePlaneBrand } from "@/components/nodeplane-brand";
import { PlatformRulesProvider } from "@/components/platform-rules-context";
import { Toaster } from "@/components/toaster";
import { Spinner } from "@/components/ui/spinner";
import { isAuthenticated } from "@/lib/auth";
import { handleUnauthorized, isApiError } from "@/lib/client";
import { useMe } from "@/queries";
import appCss from "../styles.css?url";

// biome-ignore lint/complexity/noBannedTypes: intentionally empty context for TanStack Router
export type RouterAppContext = {};
const queryClient = new QueryClient({
	queryCache: new QueryCache({ onError: (err) => handleUnauthorized(err) }),
	mutationCache: new MutationCache({
		onError: (err) => handleUnauthorized(err),
	}),
	defaultOptions: {
		queries: {
			staleTime: 30_000,
			retry: (failureCount, err) => {
				if (isApiError(err) && err.status === 401) return false;
				return failureCount < 2;
			},
		},
	},
});
export const Route = createRootRouteWithContext<RouterAppContext>()({
	beforeLoad: ({ location }) => {
		if (typeof window === "undefined") return;
		const authed = isAuthenticated();
		const isLoginPage = location.pathname === "/login";
		if (!authed && !isLoginPage) throw redirect({ to: "/login" });
		if (authed && isLoginPage) throw redirect({ to: "/" });
	},
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{
				name: "viewport",
				content: "width=device-width, initial-scale=1, viewport-fit=cover",
			},
			{ title: "NodePlane · 网络控制面板" },
			{
				name: "description",
				content: "集中管理节点分组、测速分流、流量分析与准入审批的统一工作台。",
			},
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
		],
	}),
	component: RootComponent,
});
function RootDocument({ children }: { children: ReactNode }) {
	return (
		<html lang="zh-CN" suppressHydrationWarning>
			<head>
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: first-paint theme detection; no user content
					dangerouslySetInnerHTML={{
						__html: `(()=>{let s;try{s=localStorage.getItem("theme")}catch{}const t=s==="light"||s==="dark"?s:window.matchMedia?.("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.classList.toggle("dark",t==="dark")})()`,
					}}
				/>
				<HeadContent />
			</head>
			<body>
				{children}
				<Scripts />
			</body>
		</html>
	);
}
function AuthenticatedLayout({ pathname }: { pathname: string }) {
	const navigate = useNavigate();
	const { data: me, isLoading } = useMe();
	const isPortal = pathname === "/portal";
	const isAdmin = me?.role === "admin";

	useEffect(() => {
		if (!isLoading && me && !isAdmin && !isPortal) {
			void navigate({ to: "/portal", replace: true });
		}
	}, [isLoading, me, isAdmin, isPortal, navigate]);

	if (isPortal) {
		return <Outlet />;
	}

	if (isLoading || !me || !isAdmin) {
		return (
			<div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-[var(--workspace-shell-background)] p-6">
				<NodePlaneBrand />
				<div className="flex items-center gap-2 text-muted-foreground text-xs">
					<Spinner className="size-3.5" />
					<span>正在校验工作区访问权限…</span>
				</div>
			</div>
		);
	}

	return (
		<PlatformRulesProvider>
			<AppShell>
				<Outlet />
			</AppShell>
		</PlatformRulesProvider>
	);
}

function RootComponent() {
	const { location } = useRouterState();
	// Auth is client-side; keep SSR and the first hydration render identical.
	const [mounted, setMounted] = useState(false);
	useEffect(() => setMounted(true), []);
	const authed = mounted && isAuthenticated() && location.pathname !== "/login";
	return (
		<RootDocument>
			<ThemeProvider
				attribute="class"
				defaultTheme="system"
				enableSystem
				disableTransitionOnChange
				storageKey="theme"
			>
				<QueryClientProvider client={queryClient}>
					{authed ? (
						<AuthenticatedLayout pathname={location.pathname} />
					) : (
						<div className="flex min-h-dvh items-center justify-center">
							<Outlet />
						</div>
					)}
					<Toaster />
				</QueryClientProvider>
			</ThemeProvider>
		</RootDocument>
	);
}
