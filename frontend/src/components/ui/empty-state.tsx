import { type ElementType, isValidElement, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export function EmptyState({
	icon,
	title,
	description,
	action,
	actions,
	className,
}: {
	/** Accepts a component type (e.g. `icon={Users}`) or a JSX element (e.g. `icon={<Users />}`). */
	icon?: ElementType | ReactNode;
	title: string;
	description?: string;
	action?: ReactNode;
	/** Alias for `action` — legacy compat. */
	actions?: ReactNode;
	className?: string;
}) {
	const resolvedAction = action ?? actions;

	let iconContent: ReactNode = null;
	if (icon) {
		if (isValidElement(icon)) {
			iconContent = icon;
		} else {
			const Icon = icon as ElementType;
			iconContent = <Icon className="size-5" />;
		}
	}

	return (
		<div
			className={cn(
				"m-4 flex flex-col items-center justify-center gap-3 py-12 text-center",
				className,
			)}
		>
			{iconContent && (
				<div className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
					{iconContent}
				</div>
			)}
			<p className="font-medium text-sm">{title}</p>
			{description && (
				<p className="max-w-sm text-muted-foreground text-sm">{description}</p>
			)}
			{resolvedAction && <div className="mt-1">{resolvedAction}</div>}
		</div>
	);
}
