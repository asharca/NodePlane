import { cva, type VariantProps } from "class-variance-authority";
import { LoaderCircle } from "lucide-react";
import {
	Button as MotionButton,
	type ButtonProps as MotionButtonProps,
} from "@/components/motion/button";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
	"group/button inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-medium outline-none disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-destructive [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
	{
		variants: {
			variant: {
				default: "",
				outline: "",
				secondary: "",
				ghost: "",
				destructive: "",
				"destructive-solid": "",
				success: "",
				link: "bg-transparent text-primary underline-offset-4 hover:underline",
			},
			size: {
				default: "h-9 gap-2 rounded-lg px-3.5 text-sm",
				xs: "h-7 gap-1.5 rounded-md px-2.5 text-xs",
				sm: "h-8 gap-1.5 rounded-lg px-3 text-xs",
				lg: "h-10 gap-2 rounded-lg px-4 text-sm",
				icon: "size-9 rounded-lg p-0",
				"icon-xs": "size-7 rounded-md p-0",
				"icon-sm": "size-8 rounded-lg p-0",
				"icon-lg": "size-10 rounded-lg p-0",
			},
		},
		defaultVariants: { variant: "default", size: "default" },
	},
);

/** Map NodePlane variant names to beUI motion button variants */
const MOTION_VARIANT_MAP: Record<string, MotionButtonProps["variant"]> = {
	default: "primary",
	outline: "outline",
	secondary: "secondary",
	ghost: "ghost",
	destructive: "destructive",
	"destructive-solid": "destructive",
	success: "primary",
	link: "ghost",
};

function Button({
	className,
	variant = "default",
	size = "default",
	loading = false,
	disabled,
	children,
	...props
}: Omit<MotionButtonProps, "variant" | "size"> &
	VariantProps<typeof buttonVariants> & { loading?: boolean }) {
	const motionVariant = MOTION_VARIANT_MAP[variant ?? "default"] ?? "primary";
	const motionSize =
		size === "default" || size === "xs" || size === "sm"
			? "sm"
			: size === "lg"
				? "lg"
				: size?.startsWith("icon")
					? "icon"
					: "md";

	return (
		<MotionButton
			{...(props as MotionButtonProps)}
			variant={motionVariant}
			size={motionSize}
			data-slot="button"
			aria-busy={loading || undefined}
			className={cn(
				buttonVariants({ variant, size }),
				variant === "success" && "bg-solid-success text-white hover:opacity-90",
				variant === "destructive" &&
					"bg-danger-muted text-danger hover:bg-danger-muted/75",
				variant === "destructive-solid" &&
					"bg-danger text-white hover:opacity-90",
				className,
			)}
			disabled={disabled || loading}
		>
			{loading && (
				<LoaderCircle
					aria-hidden="true"
					className="size-3.5 motion-safe:animate-spin"
				/>
			)}
			{children}
		</MotionButton>
	);
}

export { Button, buttonVariants };
