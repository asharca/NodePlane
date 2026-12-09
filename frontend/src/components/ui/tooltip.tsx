import type { ReactNode } from "react";
import { Tooltip as MotionTooltip } from "@/components/motion/tooltip";

export function Tooltip({
	content,
	children,
	side = "top",
}: {
	content: ReactNode;
	children: React.ReactElement;
	side?: "top" | "bottom" | "left" | "right";
}) {
	return (
		<MotionTooltip content={content} side={side}>
			{children}
		</MotionTooltip>
	);
}
