import { CircleAlert, RotateCcw } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
export function RequestError({
	title = "无法加载此视图",
	description = "数据加载失败，请检查网络连接后重试。",
	onRetry,
	retrying = false,
}: {
	title?: string;
	description?: string;
	onRetry: () => void;
	retrying?: boolean;
}) {
	return (
		<div role="alert" className="p-4 sm:p-6">
			<EmptyState
				icon={<CircleAlert />}
				title={title}
				description={description}
				className="border-danger-line bg-danger-muted/25"
				actions={
					<Button variant="outline" loading={retrying} onClick={onRetry}>
						<RotateCcw className="size-4" />
						重试
					</Button>
				}
			/>
		</div>
	);
}
