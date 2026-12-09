/**
 * Dialog adapter: wraps beUI CenterMorphModal.
 *
 * Per UI_LIBRARY.zh-CN.md: use CenterMorphModalContent built-in close button
 * via closeButtonLabel; do NOT render a manual close button.
 */
import type { ComponentProps, ReactNode } from "react";
import {
	CenterMorphModal,
	CenterMorphModalTrigger,
	CenterMorphModalContent,
	CenterMorphModalClose,
} from "@/components/motion/center-morph-modal";
import { cn } from "@/lib/utils";

function Dialog({
	open,
	onOpenChange,
	children,
}: {
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	children: ReactNode;
}) {
	return (
		<CenterMorphModal open={open} onOpenChange={onOpenChange}>
			{children}
		</CenterMorphModal>
	);
}

function DialogTrigger({ children }: { children: React.ReactElement }) {
	return <CenterMorphModalTrigger>{children}</CenterMorphModalTrigger>;
}

function DialogClose({ children }: { children: React.ReactElement }) {
	return <CenterMorphModalClose>{children}</CenterMorphModalClose>;
}

function DialogContent({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	return (
		<CenterMorphModalContent
			ariaLabel="Dialog"
			closeButtonLabel="Close dialog"
			className={cn("w-full max-w-lg p-6", className)}
		>
			{children}
		</CenterMorphModalContent>
	);
}

function DialogTitle({ className, ...props }: ComponentProps<"h2">) {
	return (
		<h2
			{...props}
			data-slot="dialog-title"
			className={cn("pr-9 text-base font-semibold tracking-tight", className)}
		/>
	);
}

function DialogDescription({ className, ...props }: ComponentProps<"p">) {
	return (
		<p
			{...props}
			data-slot="dialog-description"
			className={cn("mt-2 text-sm leading-6 text-muted-foreground", className)}
		/>
	);
}

function DialogFooter({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			{...props}
			className={cn(
				"mt-6 flex flex-wrap justify-end gap-2 border-t border-border/70 pt-4",
				className,
			)}
		/>
	);
}

export {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
	DialogTrigger,
};
