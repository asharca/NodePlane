import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Tactile keyboard keycap for inline Cmd/Ctrl+K hints and command palette items.
 */
export function Kbd({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<kbd
			className={cn(
				"inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-border-strong bg-muted/70 px-1.5 font-medium font-mono text-[10px] text-muted-foreground leading-none shadow-[0_1px_0_0_var(--border)]",
				className,
			)}
		>
			{children}
		</kbd>
	);
}
