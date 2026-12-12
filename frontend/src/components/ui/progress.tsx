import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Progress({
	value,
	label = "检测进度",
	className,
	...props
}: Omit<ComponentProps<"div">, "children"> & {
	value?: number | null;
	label?: string;
}) {
	const pct = typeof value === "number" ? Math.min(100, Math.max(0, value)) : 0;
	return (
		<div
			{...props}
			role="progressbar"
			aria-valuenow={pct}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-label={label}
			className={cn(
				"relative h-1.5 w-full overflow-hidden rounded-full bg-muted",
				className,
			)}
		>
			<div
				className="h-full rounded-full bg-[image:var(--color-progress)] transition-[width] duration-300"
				style={{ width: `${pct}%` }}
			/>
		</div>
	);
}
