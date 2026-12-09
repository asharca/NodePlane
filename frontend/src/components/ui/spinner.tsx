import { Loader } from "@/components/motion/loader";
import { cn } from "@/lib/utils";

export function Spinner({ className }: { className?: string }) {
	return (
		<Loader
			variant="spinner"
			size={16}
			className={cn("text-muted-foreground", className)}
		/>
	);
}
