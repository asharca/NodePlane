/**
 * Layout primitives built on beUI tokens.
 * Provides Page, PageHeader, Panel, Field, FieldLabel, FieldHint, FieldError,
 * Toolbar, SearchInput, Textarea, StatusBadge, IconButton, CopyButton.
 */
import { Check, Copy, Search, X } from "lucide-react";
import {
	type ComponentProps,
	type ElementType,
	forwardRef,
	type ReactNode,
	useCallback,
	useState,
} from "react";
import {
	AnimatedBadge,
	type AnimatedBadgeStatus,
} from "@/components/motion/animated-badge";
import { Button } from "@/components/motion/button";
import { Input as MotionInput } from "@/components/motion/input";
import { cn } from "@/lib/utils";

/* ── Page / Panel ─────────────────────────────────────────────────── */

export function Page({
	as,
	className,
	...props
}: ComponentProps<"div"> & { as?: string }) {
	const Tag = (as === "section" ? "section" : "div") as ElementType;
	return (
		<Tag
			{...props}
			className={cn(
				"flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6",
				className,
			)}
		/>
	);
}

export function PageHeader({
	title,
	description,
	actions,
	headingLevel,
	className,
	children,
	...props
}: ComponentProps<"div"> & {
	title?: string;
	description?: string;
	actions?: ReactNode;
	/** Legacy compat: ignored, always renders as appropriate heading. */
	headingLevel?: number;
}) {
	const Heading = headingLevel === 2 ? "h2" : headingLevel === 3 ? "h3" : "h1";
	return (
		<div
			{...props}
			className={cn(
				"mb-5 flex flex-wrap items-center justify-between gap-3",
				className,
			)}
		>
			{(title || description) && (
				<div className="min-w-0">
					{title && (
						<Heading className="font-semibold text-lg">{title}</Heading>
					)}
					{description && (
						<p className="mt-0.5 text-muted-foreground text-sm">
							{description}
						</p>
					)}
				</div>
			)}
			{children}
			{actions}
		</div>
	);
}

export function Panel({
	title,
	description,
	actions,
	as,
	className,
	children,
	...props
}: Omit<ComponentProps<"section">, "title"> & {
	title?: string;
	description?: string;
	actions?: ReactNode;
	as?: string;
}) {
	const Tag = (as === "div" ? "div" : "section") as ElementType;
	return (
		<Tag
			{...props}
			className={cn(
				"rounded-2xl border border-border bg-background p-5",
				className,
			)}
		>
			{(title || description || actions) && (
				<div className="mb-4 flex flex-wrap items-start justify-between gap-2">
					<div className="min-w-0">
						{title && <h2 className="font-semibold text-sm">{title}</h2>}
						{description && (
							<p className="mt-0.5 text-muted-foreground text-xs">
								{description}
							</p>
						)}
					</div>
					{actions}
				</div>
			)}
			{children}
		</Tag>
	);
}

/* ── Field ────────────────────────────────────────────────────────── */

export function Field({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			{...props}
			data-slot="field"
			className={cn("group/field flex flex-col gap-1.5", className)}
		/>
	);
}

export function FieldLabel({ className, ...props }: ComponentProps<"label">) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: htmlFor forwarded via ...props
		<label
			{...props}
			className={cn("select-none font-medium text-sm leading-none", className)}
		/>
	);
}

export function FieldHint({ className, ...props }: ComponentProps<"p">) {
	return (
		<p {...props} className={cn("text-muted-foreground text-xs", className)} />
	);
}

/** Alias for FieldHint — legacy compat for callers that import FieldDescription. */
export const FieldDescription = FieldHint;

export function FieldError({ className, ...props }: ComponentProps<"p">) {
	return (
		<p
			{...props}
			role="alert"
			className={cn("text-danger text-xs", className)}
		/>
	);
}

/* ── Toolbar / SearchInput ────────────────────────────────────────── */

export function Toolbar({
	actions,
	className,
	children,
	...props
}: ComponentProps<"div"> & { actions?: ReactNode }) {
	return (
		<div
			{...props}
			className={cn(
				"flex items-center gap-2 border-border border-b px-4 py-2",
				className,
			)}
		>
			{children}
			{actions && (
				<div className="ml-auto flex items-center gap-2">{actions}</div>
			)}
		</div>
	);
}

export function SearchInput({
	className,
	label,
	onClear,
	onKeyDown,
	classNames,
	"aria-label": ariaLabel,
	...props
}: ComponentProps<typeof MotionInput> & {
	onClear?: () => void;
}) {
	const clearButton =
		onClear && props.value ? (
			<button
				type="button"
				onClick={onClear}
				className="text-muted-foreground hover:text-foreground"
				aria-label="清空搜索"
			>
				<X className="size-3.5" />
			</button>
		) : undefined;
	const rootTokens: string[] = [];
	const fieldTokens: string[] = [];
	const inputTokens: string[] = [];
	for (const token of (className ?? "").split(/\s+/).filter(Boolean)) {
		if (
			/^(?:(?:sm|md|lg|xl|2xl):)?(?:h-|min-h-|rounded|bg-|border)/.test(token)
		) {
			fieldTokens.push(token);
		} else if (/^(?:(?:sm|md|lg|xl|2xl):)?(?:text-|font-)/.test(token)) {
			inputTokens.push(token);
		} else {
			rootTokens.push(token);
		}
	}
	return (
		<MotionInput
			type="search"
			aria-label={ariaLabel ?? label}
			{...props}
			onKeyDown={(e) => {
				onKeyDown?.(e);
				if (e.key === "Escape" && props.value && onClear) {
					e.preventDefault();
					onClear();
				}
			}}
			leftIcon={<Search className="size-3.5 text-muted-foreground" />}
			rightIcon={clearButton}
			classNames={{
				...classNames,
				root: cn("max-w-xs", rootTokens.join(" "), classNames?.root),
				field: cn("h-9 rounded-lg", fieldTokens.join(" "), classNames?.field),
				input: cn("text-sm", inputTokens.join(" "), classNames?.input),
			}}
		/>
	);
}

/* ── Textarea ─────────────────────────────────────────────────────── */

export const Textarea = forwardRef<
	HTMLTextAreaElement,
	ComponentProps<"textarea"> & { label?: string; description?: string }
>(function Textarea({ className, label, description, id, ...props }, ref) {
	const innerId =
		id ||
		(label
			? `textarea-${label.replace(/\s+/g, "-").toLowerCase()}`
			: undefined);
	return (
		<div className="flex flex-col gap-1.5">
			{label && (
				<label
					htmlFor={innerId}
					className="select-none font-medium text-sm leading-none"
				>
					{label}
				</label>
			)}
			<textarea
				ref={ref}
				id={innerId}
				{...props}
				className={cn(
					"flex min-h-[80px] w-full rounded-lg border border-border-strong/75 bg-background px-3 py-2 text-sm transition-colors placeholder:text-muted-foreground/65 hover:border-border-strong focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50",
					className,
				)}
			/>
			{description && (
				<p className="text-muted-foreground text-xs">{description}</p>
			)}
		</div>
	);
});

/* ── StatusBadge ──────────────────────────────────────────────────── */

const STATUS_MAP: Record<string, AnimatedBadgeStatus> = {
	success: "success",
	danger: "danger",
	error: "danger",
	warning: "warning",
	info: "info",
	neutral: "neutral",
	loading: "loading",
};

export function StatusBadge({
	tone = "neutral",
	label,
	children,
	dot = false,
	className,
}: {
	tone?: string;
	/** Shorthand text content. */
	label?: string;
	children?: ReactNode;
	/** Legacy compat: show a leading status icon / pulse indicator. */
	dot?: boolean;
	className?: string;
}) {
	return (
		<AnimatedBadge
			size="sm"
			status={STATUS_MAP[tone] ?? "neutral"}
			showIcon={Boolean(dot)}
			pulse={Boolean(dot) && tone === "loading"}
			className={className}
		>
			{children ?? label}
		</AnimatedBadge>
	);
}

/* ── IconButton ───────────────────────────────────────────────────── */

export function IconButton({
	label,
	icon,
	className,
	children,
	...props
}: ComponentProps<typeof Button> & {
	/** Accessible label for the icon-only button. */
	label?: string;
	icon?: ReactNode;
}) {
	return (
		<Button
			variant="ghost"
			size="icon"
			aria-label={label}
			className={cn("size-8 rounded-lg", className)}
			{...props}
		>
			{icon ?? children}
		</Button>
	);
}

/* ── CopyButton ───────────────────────────────────────────────────── */

export function CopyButton({
	text,
	className,
	label = "复制",
}: {
	text: string;
	className?: string;
	label?: string;
}) {
	const [copied, setCopied] = useState(false);
	const copy = useCallback(() => {
		navigator.clipboard.writeText(text).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		});
	}, [text]);

	return (
		<Button
			variant="ghost"
			size="icon"
			aria-label={label}
			onClick={copy}
			className={cn("size-7 rounded-md", className)}
		>
			{copied ? (
				<Check className="size-3.5 text-success" />
			) : (
				<Copy className="size-3.5" />
			)}
		</Button>
	);
}
