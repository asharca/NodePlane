import { useState } from "react";
import {
	Switch as MotionSwitch,
	type SwitchProps as MotionSwitchProps,
} from "@/components/motion/switch";

export interface SwitchProps {
	checked?: boolean;
	defaultChecked?: boolean;
	onCheckedChange?: (checked: boolean) => void;
	disabled?: boolean;
	label?: string;
	className?: string;
	"aria-label"?: string;
}

/**
 * Wraps beUI motion/switch. Bridges uncontrolled mode via internal state.
 */
export function Switch({
	checked: controlledChecked,
	defaultChecked = false,
	onCheckedChange,
	disabled,
	label,
	className,
	"aria-label": ariaLabel,
}: SwitchProps) {
	const [internal, setInternal] = useState(defaultChecked);
	const isControlled = controlledChecked !== undefined;
	const checked = isControlled ? controlledChecked : internal;

	return (
		<MotionSwitch
			checked={checked}
			onCheckedChange={(next: boolean) => {
				if (!isControlled) setInternal(next);
				onCheckedChange?.(next);
			}}
			disabled={disabled}
			label={label}
			ariaLabel={ariaLabel}
			className={className}
		/>
	);
}
