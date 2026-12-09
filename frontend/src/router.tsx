import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import Loader from "@/components/loader";
import type { RouterAppContext } from "./routes/__root";
import { routeTree } from "./routeTree.gen";

function DefaultNotFound() {
	return (
		<div className="flex min-h-[60vh] flex-col items-center justify-center px-6 py-16 text-center">
			<p className="text-sm font-medium text-muted-foreground">404</p>
			<h1 className="mt-2 text-2xl font-semibold tracking-tight">页面未找到</h1>
			<p className="mt-3 max-w-md text-sm text-muted-foreground">
				您访问的页面不存在、已被移动或链接拼写有误。
			</p>
			<a
				href="/"
				className="mt-6 inline-flex items-center rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium transition-colors hover:bg-accent"
			>
				返回首页
			</a>
		</div>
	);
}

export function createRouter() {
	return createTanStackRouter({
		routeTree,
		defaultPreload: "intent",
		defaultPendingComponent: () => <Loader />,
		defaultNotFoundComponent: DefaultNotFound,
		context: {} satisfies RouterAppContext,
	});
}

// Required by TanStack Start SSR: routerEntry must export getRouter
export function getRouter() {
	return Promise.resolve(createRouter());
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof createRouter>;
	}
}
