/**
 * Re-export beUI Input with an onChange adapter that supports both
 * the string convention (beUI) and event convention (react-hook-form,
 * existing callers that use e.target.value).
 */
import { forwardRef } from "react";
import {
	Input as MotionInput,
	type InputProps as MotionInputProps,
	type InputClassNames,
} from "@/components/motion/input";

/** Synthetic event shape compatible with both react-hook-form ChangeHandler and plain (e) => e.target.value callers. */
interface InputChangeEvent {
	target: { value: string };
	type?: string;
}

export interface InputProps extends Omit<MotionInputProps, "onChange"> {
	/** Receives a synthetic `{ target: { value } }` event (not a raw string). */
	onChange?: (event: InputChangeEvent) => void;
	/** Legacy compat: description text shown below the field. */
	description?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
	function Input({ onChange, description, ...props }, ref) {
		const adapted = onChange
			? (value: string) => {
					// Synthesize a minimal event object so callers using
					// e.target.value or react-hook-form ChangeHandler both work.
					onChange({ target: { value }, type: "change" });
				}
			: undefined;

		return <MotionInput ref={ref} {...props} onChange={adapted} />;
	},
);

export type { InputClassNames };
