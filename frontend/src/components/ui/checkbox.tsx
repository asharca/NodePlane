import { useState } from "react";
import { Checkbox as MotionCheckbox } from "@/components/motion/checkbox";

export interface CheckboxProps {
	checked?: boolean;
	defaultChecked?: boolean;
	onCheckedChange?: (checked: boolean) => void;
	disabled?: boolean;
	indeterminate?: boolean;
	label?: string;
	description?: string;
	className?: string;
	id?: string;
	name?: string;
	"aria-label"?: string;
	"aria-describedby"?: string;
}

/**
 * Wraps beUI motion/checkbox. Bridges uncontrolled mode via internal state
 * when `checked` is not provided.
 */
export function Checkbox({
	checked: controlledChecked,
	defaultChecked = false,
	onCheckedChange,
	disabled,
	indeterminate,
	label,
	description,
	className,
	id,
	"aria-label": ariaLabel,
	"aria-describedby": ariaDescribedby,
}: CheckboxProps) {
	const [internal, setInternal] = useState(defaultChecked);
	const isControlled = controlledChecked !== undefined;
	const checked = isControlled ? controlledChecked : internal;

	return (
		<MotionCheckbox
			checked={checked}
			onCheckedChange={(next: boolean) => {
				if (!isControlled) setInternal(next);
				onCheckedChange?.(next);
			}}
			disabled={disabled}
			indeterminate={indeterminate}
			label={label}
			description={description}
			className={className}
			id={id}
			aria-label={ariaLabel}
			aria-describedby={ariaDescribedby}
		/>
	);
}
