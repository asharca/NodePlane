/**
 * Select adapter: wraps beUI motion/select preserving both the compound API
 * and the old asharca shorthand `<Select label items value onValueChange />`.
 */
import type { ComponentProps, ReactNode } from "react";
import {
	Select as MotionSelect,
	SelectContent as MotionSelectContent,
	SelectItem as MotionSelectItem,
	type SelectProps as MotionSelectProps,
	SelectTrigger as MotionSelectTrigger,
	SelectValue as MotionSelectValue,
	type SelectItemProps,
} from "@/components/motion/select";
import { cn } from "@/lib/utils";

interface SelectShorthandProps {
	/** Asharca compat: visible label above the select. */
	label?: string;
	/** Asharca compat: array of option items. */
	items?: Array<{ value: string; label: string }>;
	/** Asharca compat: placeholder text. */
	placeholder?: string;
	value?: string;
	onValueChange?: (value: string) => void;
	disabled?: boolean;
	className?: string;
	children?: ReactNode;
}

type SelectProps = MotionSelectProps | SelectShorthandProps;

/** Detects shorthand (items/label props) vs compound (children-only) usage. */
function Select(props: SelectProps) {
	const { label, items, placeholder } = props as SelectShorthandProps;
	if (items) {
		// Shorthand mode: render the full compound structure
		return (
			<div
				className={cn(
					"flex flex-col gap-1.5",
					(props as SelectShorthandProps).className,
				)}
			>
				{label && (
					<span className="select-none font-medium text-sm leading-none">
						{label}
					</span>
				)}
				<MotionSelect
					value={props.value}
					onValueChange={props.onValueChange}
					disabled={props.disabled}
				>
					<MotionSelectTrigger>
						<MotionSelectValue placeholder={placeholder} />
					</MotionSelectTrigger>
					<MotionSelectContent>
						{items.map((item) => (
							<MotionSelectItem key={item.value} value={item.value}>
								{item.label}
							</MotionSelectItem>
						))}
					</MotionSelectContent>
				</MotionSelect>
			</div>
		);
	}
	// Compound mode: pass through to beUI Select
	return <MotionSelect {...(props as MotionSelectProps)} />;
}

const SelectValue = MotionSelectValue;
const SelectItem = MotionSelectItem;

/** Wraps beUI SelectTrigger with extra props callers rely on (size, id, aria-label). */
function SelectTrigger({
	size,
	id,
	"aria-label": ariaLabel,
	className,
	children,
	...props
}: ComponentProps<typeof MotionSelectTrigger> & {
	size?: "sm" | "default";
	id?: string;
	"aria-label"?: string;
}) {
	return (
		<MotionSelectTrigger
			{...props}
			id={id}
			aria-label={ariaLabel}
			className={cn(size === "sm" && "h-8 text-xs", className)}
		>
			{children}
		</MotionSelectTrigger>
	);
}

/** Wraps beUI SelectContent, ignoring extra positioning props callers pass. */
function SelectContent({
	align,
	alignItemWithTrigger,
	className,
	children,
	...props
}: ComponentProps<typeof MotionSelectContent> & {
	align?: string;
	alignItemWithTrigger?: boolean;
}) {
	return (
		<MotionSelectContent {...props} className={className}>
			{children}
		</MotionSelectContent>
	);
}

export { SelectGroup, SelectLabel, SelectSeparator } from "./select-compat";
export {
	Select,
	SelectContent,
	SelectItem,
	type SelectItemProps,
	type SelectProps,
	SelectTrigger,
	SelectValue,
};
