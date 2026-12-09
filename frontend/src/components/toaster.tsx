import { useSyncExternalStore } from "react";
import { AnimatedToastStack } from "@/components/motion/animated-toast-stack";
import { toast } from "@/lib/toast";

function subscribe(callback: () => void) {
	return toast.subscribe(callback);
}

function getSnapshot() {
	return toast.getToasts();
}

export function Toaster() {
	const toasts = useSyncExternalStore(subscribe, getSnapshot, () => []);

	return (
		<AnimatedToastStack
			toasts={toasts}
			onDismiss={toast.dismiss}
			position="top-center"
			fixed
		/>
	);
}
