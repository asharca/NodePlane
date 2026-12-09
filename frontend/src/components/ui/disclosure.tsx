import { ChevronRight } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useState } from "react";
import { EASE_OUT } from "@/lib/ease";
import { cn } from "@/lib/utils";

/**
 * Animated progressive-disclosure container with smooth spatial continuity.
 */
export function Disclosure({
	title,
	summary,
	icon,
	defaultOpen = false,
	open: controlledOpen,
	onOpenChange,
	className,
	triggerClassName,
	contentClassName,
	children,
}: {
	title: ReactNode;
	/** Optional compact summary displayed on the right while collapsed. */
	summary?: ReactNode;
	icon?: ReactNode;
	defaultOpen?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	className?: string;
	triggerClassName?: string;
	contentClassName?: string;
	children: ReactNode;
}) {
	const [internalOpen, setInternalOpen] = useState(defaultOpen);
	const isOpen = controlledOpen ?? internalOpen;
	const reduce = useReducedMotion();

	const toggle = () => {
		const next = !isOpen;
		if (controlledOpen === undefined) setInternalOpen(next);
		onOpenChange?.(next);
	};

	return (
		<div
			className={cn(
				"overflow-hidden rounded-xl border border-border/80 bg-card/50 transition-colors",
				className,
			)}
		>
			<button
				type="button"
				aria-expanded={isOpen}
				onClick={toggle}
				className={cn(
					"flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-muted/40",
					triggerClassName,
				)}
			>
				<span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
					{icon && (
						<span className="shrink-0 text-muted-foreground">{icon}</span>
					)}
					<span className="truncate">{title}</span>
				</span>
				<span className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
					{!isOpen && summary ? (
						<span className="hidden max-w-md truncate sm:inline">
							{summary}
						</span>
					) : null}
					<ChevronRight
						aria-hidden="true"
						className={cn(
							"size-3.5 text-muted-foreground transition-transform duration-200",
							isOpen && "rotate-90",
						)}
					/>
				</span>
			</button>
			<AnimatePresence initial={false}>
				{isOpen ? (
					<motion.div
						key="content"
						initial={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
						animate={reduce ? { opacity: 1 } : { height: "auto", opacity: 1 }}
						exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
						transition={{ duration: 0.2, ease: EASE_OUT }}
						className="overflow-hidden"
					>
						<div
							className={cn(
								"border-border/70 border-t px-3.5 py-3",
								contentClassName,
							)}
						>
							{children}
						</div>
					</motion.div>
				) : null}
			</AnimatePresence>
		</div>
	);
}
