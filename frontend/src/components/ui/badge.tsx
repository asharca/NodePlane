import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import {
	AnimatedBadge,
	type AnimatedBadgeStatus,
} from "@/components/motion/animated-badge";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
	"inline-flex shrink-0 items-center gap-1 rounded-full border px-2 font-medium text-[11px] leading-normal",
	{
		variants: {
			tone: {
				success:
					"border-success-line bg-success-muted text-success dark:text-success",
				danger:
					"border-danger-line bg-danger-muted text-danger dark:text-danger",
				warning:
					"border-warning-line bg-warning-muted text-warning dark:text-warning",
				info: "border-info-line bg-info-muted text-info",
				neutral: "border-border bg-secondary text-muted-foreground",
			},
		},
		defaultVariants: { tone: "neutral" },
	},
);

const TONE_TO_STATUS: Record<string, AnimatedBadgeStatus> = {
	success: "success",
	danger: "danger",
	warning: "warning",
	info: "info",
	neutral: "neutral",
};

function Badge({
	className,
	tone,
	...props
}: ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
	return (
		<AnimatedBadge
			size="sm"
			status={TONE_TO_STATUS[tone ?? "neutral"] ?? "neutral"}
			showIcon={false}
			className={cn(badgeVariants({ tone }), className)}
			{...(props as Record<string, unknown>)}
		>
			{props.children}
		</AnimatedBadge>
	);
}

export { Badge, badgeVariants };
