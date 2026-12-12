import type { ComponentProps } from "react";
import {
	Card as MotionCard,
	CardAction as MotionCardAction,
	CardContent as MotionCardContent,
	CardDescription as MotionCardDescription,
	CardFooter as MotionCardFooter,
	CardHeader as MotionCardHeader,
	CardTitle as MotionCardTitle,
} from "@/components/motion/card";
import { cn } from "@/lib/utils";

function Card({
	className,
	size,
	padded,
	muted,
	...props
}: Omit<ComponentProps<typeof MotionCard>, "size" | "variant"> & {
	size?: "default" | "sm" | "compact";
	padded?: boolean;
	muted?: boolean;
}) {
	const motionSize =
		size === "sm" || size === "compact" ? "compact" : "default";
	return (
		<MotionCard
			{...props}
			variant={muted ? "muted" : "outlined"}
			size={motionSize}
			className={cn(
				"overflow-hidden text-sm has-data-[slot=card-footer]:pb-0",
				padded === false && "gap-0 py-0",
				className,
			)}
		/>
	);
}

function CardHeader({ className, ...props }: ComponentProps<"div">) {
	return <MotionCardHeader {...props} className={className} />;
}

function CardTitle({ className, ...props }: ComponentProps<"div">) {
	return (
		<MotionCardTitle
			{...(props as ComponentProps<typeof MotionCardTitle>)}
			className={className}
		/>
	);
}

function CardDescription({ className, ...props }: ComponentProps<"div">) {
	return (
		<MotionCardDescription
			{...(props as ComponentProps<typeof MotionCardDescription>)}
			className={cn("text-sm leading-6", className)}
		/>
	);
}

function CardAction({ className, ...props }: ComponentProps<"div">) {
	return <MotionCardAction {...props} className={className} />;
}

function CardContent({ className, ...props }: ComponentProps<"div">) {
	return <MotionCardContent {...props} className={className} />;
}

function CardFooter({ className, ...props }: ComponentProps<"div">) {
	return (
		<MotionCardFooter
			{...props}
			className={cn("border-border border-t bg-muted/25 py-4", className)}
		/>
	);
}

export {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
};
