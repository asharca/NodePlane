import { Check, Copy } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

export function CopyButton({
	text,
	className,
}: {
	text: string;
	className?: string;
}) {
	const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
	const copy = useCallback(() => {
		navigator.clipboard.writeText(text).then(
			() => {
				setStatus("copied");
				setTimeout(() => setStatus("idle"), 1500);
			},
			() => {
				toast.error("Could not copy to clipboard");
				setStatus("failed");
				setTimeout(() => setStatus("idle"), 1500);
			},
		);
	}, [text]);

	return (
		<>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label="Copy to clipboard"
				onClick={copy}
				className={cn("size-7 rounded-lg", className)}
			>
				{status === "copied" ? (
					<Check className="size-3.5 text-success" />
				) : (
					<Copy className="size-3.5" />
				)}
			</Button>
			<span role="status" className="sr-only">
				{status === "copied" ? "已复制" : status === "failed" ? "复制失败" : ""}
			</span>
		</>
	);
}
