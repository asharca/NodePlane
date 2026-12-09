/**
 * Re-export beUI Input with a native ChangeEvent adapter so react-hook-form
 * register(), uncontrolled refs, and plain (e) => e.target.value callers all work.
 * Also splits height/padding/typography utility classes onto the inner field/input
 * so passing e.g. `className="h-8 w-52 font-mono text-xs"` never crushes the wrapper.
 */
import { type ChangeEvent, forwardRef } from "react";
import {
	type InputClassNames,
	Input as MotionInput,
	type InputProps as MotionInputProps,
} from "@/components/motion/input";
import { cn } from "@/lib/utils";

export interface InputProps extends Omit<MotionInputProps, "onChange"> {
	onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
	/** Legacy compat: description text shown below the field. */
	description?: string;
}

const FIELD_CLASS_RE =
	/^(?:(?:sm|md|lg|xl|2xl):)?(?:h-|min-h-|rounded|bg-|border)/;
const INPUT_CLASS_RE =
	/^(?:(?:sm|md|lg|xl|2xl):)?(?:text-|font-|leading-|tracking-|pl-|pr-|px-|py-|text-left|text-right|text-center|tabular-nums|placeholder:)/;

function splitInputClasses(className?: string) {
	if (!className)
		return { root: undefined, field: undefined, input: undefined };
	const root: string[] = [];
	const field: string[] = [];
	const input: string[] = [];
	for (const token of className.split(/\s+/).filter(Boolean)) {
		if (FIELD_CLASS_RE.test(token)) {
			field.push(token);
		} else if (INPUT_CLASS_RE.test(token)) {
			input.push(token);
		} else {
			root.push(token);
		}
	}
	return {
		root: root.join(" ") || undefined,
		field: field.join(" ") || undefined,
		input: input.join(" ") || undefined,
	};
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
	{ onChange, description, className, classNames, ...props },
	ref,
) {
	const split = splitInputClasses(className);
	const mergedClassNames: InputClassNames = {
		...classNames,
		root: cn(split.root, classNames?.root) || undefined,
		field: cn(split.field, classNames?.field) || undefined,
		input: cn(split.input, classNames?.input) || undefined,
	};

	const adapted = onChange
		? (_value: string, event: ChangeEvent<HTMLInputElement>) => {
				onChange(event);
			}
		: undefined;

	return (
		<div className={cn(description ? "flex flex-col gap-1" : "contents")}>
			<MotionInput
				ref={ref}
				{...props}
				classNames={mergedClassNames}
				onChange={adapted}
			/>
			{description ? (
				<p className="px-1 text-muted-foreground text-xs">{description}</p>
			) : null}
		</div>
	);
});

export type { InputClassNames };
