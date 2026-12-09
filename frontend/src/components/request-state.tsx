import { CircleAlert, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/utils";

export function RequestError({
	title = "无法加载此视图",
	description = "数据加载失败，请检查网络连接后重试。",
	onRetry,
	retrying = false,
	compact = false,
	className,
}: {
	title?: string;
	description?: string;
	onRetry: () => void;
	retrying?: boolean;
	compact?: boolean;
	className?: string;
}) {
	return (
		<div role="alert" className={cn(compact ? "p-2" : "p-4 sm:p-6", className)}>
			<EmptyState
				icon={<CircleAlert className="text-danger" />}
				title={title}
				description={description}
				className={cn(
					"rounded-2xl border border-danger-line bg-danger-muted/20",
					compact ? "m-0 py-6" : "",
				)}
				actions={
					<Button
						variant="outline"
						size={compact ? "sm" : "default"}
						loading={retrying}
						onClick={onRetry}
					>
						<RotateCcw className="size-3.5" />
						重试
					</Button>
				}
			/>
		</div>
	);
}
