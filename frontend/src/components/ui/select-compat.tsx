/**
 * Lightweight shims for Select compound parts that the beUI motion/select
 * API does not export under the same names.
 */
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function SelectGroup({
	className,
	children,
	...props
}: ComponentProps<"fieldset"> & { children: ReactNode }) {
	return (
		<fieldset {...props} className={cn("border-none py-1", className)}>
			{children}
		</fieldset>
	);
}

export function SelectLabel({ className, ...props }: ComponentProps<"legend">) {
	return (
		<legend
			{...props}
			className={cn(
				"px-2.5 py-1.5 font-medium text-muted-foreground text-xs",
				className,
			)}
		/>
	);
}

export function SelectSeparator({ className, ...props }: ComponentProps<"hr">) {
	return (
		<hr
			{...props}
			className={cn("-mx-1 my-1 border-border border-t", className)}
		/>
	);
}
