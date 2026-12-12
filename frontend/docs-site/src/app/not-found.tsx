import Link from "next/link";

export default function NotFound() {
	return (
		<div className="flex min-h-[60vh] flex-col items-center justify-center px-6 py-16 text-center">
			<p className="font-medium text-fd-muted-foreground text-sm">404</p>
			<h1 className="mt-2 font-semibold text-2xl text-fd-foreground tracking-tight">
				页面未找到
			</h1>
			<p className="mt-3 max-w-md text-fd-muted-foreground text-sm leading-relaxed">
				您访问的文档页面可能已被移动、删除或链接拼写有误。
			</p>
			<Link
				href="/"
				className="mt-6 inline-flex items-center rounded-lg border border-fd-border bg-fd-card px-4 py-2 font-medium text-fd-foreground text-sm transition-colors hover:bg-fd-accent"
			>
				返回文档首页
			</Link>
		</div>
	);
}
