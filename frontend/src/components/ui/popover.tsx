/**
 * Popover adapter wrapping beUI motion/popover-morph.
 */
import type { ReactElement, ReactNode } from "react";
import {
	MorphPopover,
	MorphPopoverContent,
	MorphPopoverTrigger,
} from "@/components/motion/popover-morph";
import { cn } from "@/lib/utils";

function Popover({
	open,
	onOpenChange,
	children,
}: {
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	children: ReactNode;
}) {
	return (
		<MorphPopover open={open} onOpenChange={onOpenChange}>
			{children}
		</MorphPopover>
	);
}

function PopoverTrigger({ children }: { children: ReactElement }) {
	return <MorphPopoverTrigger>{children}</MorphPopoverTrigger>;
}

function PopoverContent({
	className,
	children,
	align,
}: {
	className?: string;
	children: ReactNode;
	/** Legacy compat: ignored, beUI positions automatically. */
	align?: string;
}) {
	return (
		<MorphPopoverContent
			radius={12}
			className={cn(
				"w-72 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-[var(--shadow-popover)]",
				className,
			)}
		>
			{children}
		</MorphPopoverContent>
	);
}

export { Popover, PopoverContent, PopoverTrigger };
