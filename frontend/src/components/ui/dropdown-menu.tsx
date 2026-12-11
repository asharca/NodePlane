/**
 * DropdownMenu adapter: composable menu with beUI styling.
 */
import {
	type ComponentProps,
	type ReactNode,
	type RefObject,
	createContext,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { cn } from "@/lib/utils";

const DropdownCtx = createContext<{
	open: boolean;
	setOpen: (o: boolean) => void;
	containerRef: RefObject<HTMLDivElement | null>;
}>({ open: false, setOpen: () => {}, containerRef: { current: null } });

function DropdownMenu({
	children,
	open: controlledOpen,
	onOpenChange,
}: {
	children: ReactNode;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}) {
	const [internal, setInternal] = useState(false);
	const containerRef = useRef<HTMLDivElement>(null);
	const isControlled = controlledOpen !== undefined;
	const open = isControlled ? controlledOpen : internal;
	const setOpen = (next: boolean) => {
		if (!isControlled) setInternal(next);
		onOpenChange?.(next);
	};

	return (
		<DropdownCtx.Provider value={{ open, setOpen, containerRef }}>
			<div ref={containerRef} className="relative">
				{children}
			</div>
		</DropdownCtx.Provider>
	);
}

function DropdownMenuTrigger({
	children,
	className,
	...props
}: ComponentProps<"button"> & { children?: ReactNode }) {
	const { open, setOpen } = useContext(DropdownCtx);
	return (
		<button
			type="button"
			data-slot="dropdown-menu-trigger"
			aria-expanded={open}
			aria-haspopup="menu"
			onClick={() => setOpen(!open)}
			className={className}
			{...props}
		>
			{children}
		</button>
	);
}

function DropdownMenuContent({
	children,
	className,
	align = "end",
}: {
	children: ReactNode;
	className?: string;
	align?: "start" | "end";
}) {
	const { open, setOpen, containerRef } = useContext(DropdownCtx);

	const updatePosition = useCallback(() => {
		const trigger = triggerRef.current;
		const content = contentRef.current;
		if (!trigger || !content) return;

		const rect = trigger.getBoundingClientRect();
		// Close if trigger scrolled completely out of the viewport.
		if (
			rect.bottom < 0 ||
			rect.top > window.innerHeight ||
			rect.right < 0 ||
			rect.left > window.innerWidth
		) {
			setOpen(false);
			return;
		}

		const menuW = content.offsetWidth;
		const menuH = content.offsetHeight;
		const margin = 8;

		let left = align === "end" ? rect.right - menuW : rect.left;
		left = Math.max(margin, Math.min(left, window.innerWidth - menuW - margin));

		const spaceBelow = window.innerHeight - rect.bottom - margin;
		const spaceAbove = rect.top - margin;
		let top = rect.bottom + sideOffset;
		if (spaceBelow < menuH && spaceAbove > spaceBelow) {
			top = Math.max(margin, rect.top - menuH - sideOffset);
		} else {
			top = Math.min(
				top,
				Math.max(margin, window.innerHeight - menuH - margin),
			);
		}

		setPos({ top, left, ready: true });
	}, [align, sideOffset, triggerRef, setOpen]);

	useLayoutEffect(() => {
		if (!open) {
			setPos((p) => (p.ready ? { ...p, ready: false } : p));
			return;
		}
		updatePosition();
	}, [open, updatePosition]);

	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false);
		};
		const onClick = (e: MouseEvent) => {
			if (
				containerRef.current &&
				!containerRef.current.contains(e.target as Node)
			) {
				setOpen(false);
			}
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("pointerdown", onClick);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("pointerdown", onClick);
		};
	}, [open, setOpen, containerRef]);

	if (!open) return null;

	return (
		<div
			role="menu"
			data-slot="dropdown-menu-content"
			className={cn(
				"absolute top-full z-50 mt-1 min-w-[8rem] overflow-hidden rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-[var(--shadow-popover)]",
				align === "end" ? "right-0" : "left-0",
				className,
			)}
		>
			{children}
		</div>
	);
}

function DropdownMenuItem({
	className,
	inset,
	variant = "default",
	onClick,
	children,
	...props
}: ComponentProps<"button"> & {
	inset?: boolean;
	variant?: "default" | "destructive";
}) {
	const { setOpen } = useContext(DropdownCtx);
	return (
		<button
			type="button"
			role="menuitem"
			data-slot="dropdown-menu-item"
			{...props}
			className={cn(
				"flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm outline-none transition-colors hover:bg-muted focus-visible:bg-muted",
				variant === "destructive" && "text-danger hover:text-danger",
				inset && "pl-8",
				className,
			)}
			onClick={(e) => {
				onClick?.(e);
				setOpen(false);
			}}
		>
			{children}
		</button>
	);
}

function DropdownMenuSeparator({
	className,
	...props
}: ComponentProps<"hr">) {
	return (
		<hr
			{...props}
			className={cn("-mx-1 my-1 border-t border-border", className)}
		/>
	);
}

function DropdownMenuLabel({
	className,
	...props
}: ComponentProps<"div">) {
	return (
		<div
			{...props}
			className={cn(
				"px-2.5 py-1.5 text-xs font-medium text-muted-foreground",
				className,
			)}
		/>
	);
}

function DropdownMenuGroup({ children, ...props }: ComponentProps<"fieldset">) {
	return (
		<fieldset className="border-none" {...props}>
			{children}
		</fieldset>
	);
}

export {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
};
