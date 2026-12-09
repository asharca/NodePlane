import { RotateCcw, Save } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Button } from "@/components/ui/button";
import { EASE_OUT } from "@/lib/ease";
import { cn } from "@/lib/utils";

/**
 * Sticky spatial bar appearing smoothly whenever a settings or editor form
 * has unsaved edits, providing instant visual clarity and one-click reset/save.
 */
export function UnsavedChangesBar({
	dirty,
	saving = false,
	saveLabel = "保存更改",
	message = "您有尚未保存的更改",
	onReset,
	onSave,
	submitButton = false,
	className,
}: {
	dirty: boolean;
	saving?: boolean;
	saveLabel?: string;
	message?: string;
	onReset?: () => void;
	onSave?: () => void;
	/** Set true when rendered inside a <form> so clicking Save submits it. */
	submitButton?: boolean;
	className?: string;
}) {
	const reduce = useReducedMotion();

	return (
		<AnimatePresence>
			{dirty ? (
				<motion.div
					initial={reduce ? { opacity: 0 } : { opacity: 0, y: 12 }}
					animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
					exit={reduce ? { opacity: 0 } : { opacity: 0, y: 10 }}
					transition={{ duration: 0.18, ease: EASE_OUT }}
					className={cn(
						"sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-card/95 px-4 py-2.5 shadow-[var(--shadow-popover)] backdrop-blur-md",
						className,
					)}
				>
					<div className="flex items-center gap-2 text-xs">
						<span
							aria-hidden="true"
							className="size-2 shrink-0 rounded-full bg-warning"
						/>
						<span className="font-medium text-foreground">{message}</span>
					</div>
					<div className="flex items-center gap-2">
						{onReset ? (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={saving}
								onClick={onReset}
							>
								<RotateCcw className="size-3.5" />
								还原
							</Button>
						) : null}
						<Button
							type={submitButton ? "submit" : "button"}
							variant="default"
							size="sm"
							loading={saving}
							onClick={submitButton ? undefined : onSave}
						>
							<Save className="size-3.5" />
							{saveLabel}
						</Button>
					</div>
				</motion.div>
			) : null}
		</AnimatePresence>
	);
}
