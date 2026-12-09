import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import Loader from "@/components/loader";
import type { RouterAppContext } from "./routes/__root";
import { routeTree } from "./routeTree.gen";

function DefaultNotFound() {
	return (
		<div className="flex min-h-[60vh] flex-col items-center justify-center px-6 py-16 text-center">
			<p className="font-medium text-muted-foreground text-sm">404</p>
			<h1 className="mt-2 font-semibold text-2xl tracking-tight">页面未找到</h1>
			<p className="mt-3 max-w-md text-muted-foreground text-sm">
				您访问的页面不存在、已被移动或链接拼写有误。
			</p>
			<a
				href="/"
				className="mt-6 inline-flex items-center rounded-lg border border-border bg-card px-4 py-2 font-medium text-sm transition-colors hover:bg-accent"
			>
				返回首页
			</a>
		</div>
	);
}

function DefaultError({ error, reset }: { error: Error; reset: () => void }) {
	return (
		<div className="flex min-h-[60vh] flex-col items-center justify-center px-6 py-16 text-center">
			<p className="font-medium text-danger text-xs uppercase tracking-wider">
				页面渲染异常
			</p>
			<h1 className="mt-2 font-semibold text-xl tracking-tight">
				当前页面遇到未预期错误
			</h1>
			<p className="mt-2 max-w-md text-muted-foreground text-sm">
				{error?.message || "请尝试刷新重试，或返回首页继续操作。"}
			</p>
			<div className="mt-6 flex items-center gap-2.5">
				<button
					type="button"
					onClick={() => reset()}
					className="inline-flex items-center rounded-xl bg-primary px-4 py-2 font-medium text-primary-foreground text-sm transition-opacity hover:opacity-90"
				>
					重试加载
				</button>
				<a
					href="/"
					className="inline-flex items-center rounded-xl border border-border bg-card px-4 py-2 font-medium text-sm transition-colors hover:bg-muted"
				>
					返回首页
				</a>
			</div>
		</div>
	);
}

export function createRouter() {
	return createTanStackRouter({
		routeTree,
		defaultPreload: "intent",
		defaultPendingComponent: () => <Loader />,
		defaultNotFoundComponent: DefaultNotFound,
		defaultErrorComponent: DefaultError,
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
