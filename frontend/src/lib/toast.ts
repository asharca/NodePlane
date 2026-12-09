/**
 * Global toast API backed by beUI AnimatedToastStack.
 *
 * Usage:
 *   import { toast } from "@/lib/toast";
 *   toast.success("Saved");
 *   toast.error("Something went wrong");
 *   toast.info("Heads up");
 *   toast.warning("Careful!");
 *   toast.loading("Working...");
 *   toast("Plain message");
 *   toast.dismiss(id);
 */

import type { AnimatedToast, ToastInput, ToastStatus } from "@/components/motion/animated-toast-stack";

type ToastListener = () => void;

let toasts: AnimatedToast[] = [];
let idSeed = 0;
const listeners = new Set<ToastListener>();
const DEFAULT_DURATION = 4200;

function notify() {
	for (const fn of listeners) fn();
}

function createToast(input: ToastInput): AnimatedToast {
	return {
		duration: DEFAULT_DURATION,
		dismissible: true,
		...input,
		id: input.id ?? `t-${Date.now()}-${idSeed++}`,
		createdAt: Date.now(),
	};
}

function show(input: ToastInput): string {
	const t = createToast(input);
	toasts = [...toasts, t];
	notify();
	return t.id;
}

function statusToast(status: ToastStatus, title: string, opts?: Partial<ToastInput>): string {
	return show({ ...opts, title, status });
}

/** Call as `toast("message")` or use `toast.success(...)` etc. */
function toast(title: string, opts?: Partial<ToastInput>): string {
	return show({ ...opts, title, status: "neutral" });
}

toast.success = (title: string, opts?: Partial<ToastInput>) => statusToast("success", title, opts);
toast.error = (title: string, opts?: Partial<ToastInput>) => statusToast("error", title, opts);
toast.info = (title: string, opts?: Partial<ToastInput>) => statusToast("info", title, opts);
toast.warning = (title: string, opts?: Partial<ToastInput>) => statusToast("info", title, opts);
toast.loading = (title: string, opts?: Partial<ToastInput>) => statusToast("loading", title, opts);

toast.dismiss = (id: string) => {
	toasts = toasts.filter((t) => t.id !== id);
	notify();
};

toast.update = (id: string, patch: Partial<ToastInput>) => {
	toasts = toasts.map((t) =>
		t.id === id
			? { ...t, ...patch, id, createdAt: patch.duration === undefined ? t.createdAt : Date.now() }
			: t,
	);
	notify();
};

/** Subscribe to toast state changes — used by the Toaster component. */
toast.subscribe = (fn: ToastListener) => {
	listeners.add(fn);
	return () => { listeners.delete(fn); };
};

/** Read current toasts — used by the Toaster component. */
toast.getToasts = () => toasts;

export { toast };
