import { useSyncExternalStore } from "react";
import {
	type AnimatedToast,
	AnimatedToastStack,
} from "@/components/motion/animated-toast-stack";
import { toast } from "@/lib/toast";

const EMPTY_TOASTS: AnimatedToast[] = [];

function subscribe(callback: () => void) {
	return toast.subscribe(callback);
}

function getSnapshot() {
	return toast.getToasts();
}

function getServerSnapshot() {
	return EMPTY_TOASTS;
}

export function Toaster() {
	const toasts = useSyncExternalStore(
		subscribe,
		getSnapshot,
		getServerSnapshot,
	);

	return (
		<AnimatedToastStack
			toasts={toasts}
			onDismiss={toast.dismiss}
			position="top-center"
			fixed
		/>
	);
}
