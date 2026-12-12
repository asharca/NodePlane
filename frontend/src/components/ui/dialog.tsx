/**
 * Dialog adapter: wraps beUI CenterMorphModal.
 *
 * Per UI_LIBRARY.zh-CN.md: use CenterMorphModalContent built-in close button
 * via closeButtonLabel; do NOT render a manual close button.
 */
import type { ComponentProps, ReactNode } from "react";
import {
	CenterMorphModal,
	CenterMorphModalClose,
	CenterMorphModalContent,
	CenterMorphModalTrigger,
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
			ariaLabel="对话框"
			closeButtonLabel="关闭弹窗"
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
			className={cn("pr-9 font-semibold text-base tracking-tight", className)}
		/>
	);
}

function DialogDescription({ className, ...props }: ComponentProps<"p">) {
	return (
		<p
			{...props}
			data-slot="dialog-description"
			className={cn("mt-2 text-muted-foreground text-sm leading-6", className)}
		/>
	);
}

function DialogFooter({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			{...props}
			className={cn(
				"mt-6 flex flex-wrap justify-end gap-2 border-border/70 border-t pt-4",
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
