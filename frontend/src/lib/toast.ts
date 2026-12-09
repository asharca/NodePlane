/**
 * Global toast API backed by beUI AnimatedToastStack.
 *
 * Supports hover pause/resume, countdown progress bars, and lifecycle hooks
 * for undoable deferred actions.
 */

import type {
	AnimatedToast,
	ToastInput,
	ToastStatus,
} from "@/components/motion/animated-toast-stack";

type ToastListener = () => void;

export type ToastOptions = Partial<ToastInput> & {
	/** Called when the toast auto-dismisses after its duration elapses. */
	onExpire?: () => void;
	/** Called when the user explicitly dismisses the toast (close button / swipe). */
	onManualDismiss?: () => void;
};

interface TimerState {
	timer: ReturnType<typeof setTimeout> | null;
	remaining: number;
	startedAt: number;
	paused: boolean;
	onExpire?: () => void;
	onManualDismiss?: () => void;
}

let toasts: AnimatedToast[] = [];
let idSeed = 0;
const listeners = new Set<ToastListener>();
const timers = new Map<string, TimerState>();
const DEFAULT_DURATION = 4200;

function notify() {
	for (const fn of listeners) fn();
}

function clearTimer(id: string) {
	const existing = timers.get(id);
	if (existing?.timer) {
		clearTimeout(existing.timer);
	}
	timers.delete(id);
}

function armTimer(id: string, state: TimerState) {
	if (typeof window === "undefined" || state.remaining <= 0) return;
	state.startedAt = Date.now();
	state.paused = false;
	state.timer = setTimeout(() => {
		const current = timers.get(id);
		timers.delete(id);
		toasts = toasts.filter((t) => t.id !== id);
		notify();
		current?.onExpire?.();
	}, state.remaining);
}

function scheduleDismiss(
	id: string,
	duration: number,
	hooks?: { onExpire?: () => void; onManualDismiss?: () => void },
) {
	clearTimer(id);
	if (typeof window === "undefined" || duration <= 0) return;
	const state: TimerState = {
		timer: null,
		remaining: duration,
		startedAt: Date.now(),
		paused: false,
		onExpire: hooks?.onExpire,
		onManualDismiss: hooks?.onManualDismiss,
	};
	timers.set(id, state);
	armTimer(id, state);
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

function show(input: ToastOptions & { title: ToastInput["title"] }): string {
	const { onExpire, onManualDismiss, ...toastInput } = input;
	const t = createToast(toastInput);
	toasts = [...toasts, t];
	notify();
	scheduleDismiss(t.id, t.duration ?? DEFAULT_DURATION, {
		onExpire,
		onManualDismiss,
	});
	return t.id;
}

function statusToast(
	status: ToastStatus,
	title: string,
	opts?: ToastOptions,
): string {
	return show({ ...opts, title, status });
}

/** Call as `toast("message")` or use `toast.success(...)` etc. */
function toast(title: string, opts?: ToastOptions): string {
	return show({ ...opts, title, status: "neutral" });
}

toast.success = (title: string, opts?: ToastOptions) =>
	statusToast("success", title, opts);
toast.error = (title: string, opts?: ToastOptions) =>
	statusToast("error", title, opts);
toast.info = (title: string, opts?: ToastOptions) =>
	statusToast("info", title, opts);
toast.warning = (title: string, opts?: ToastOptions) =>
	statusToast("info", title, opts);
toast.loading = (title: string, opts?: ToastOptions) =>
	statusToast("loading", title, { duration: 0, ...opts });

toast.pause = (id: string) => {
	const state = timers.get(id);
	if (!state || state.paused) return;
	if (state.timer) {
		clearTimeout(state.timer);
		state.timer = null;
	}
	const elapsed = Date.now() - state.startedAt;
	state.remaining = Math.max(0, state.remaining - elapsed);
	state.paused = true;
};

toast.resume = (id: string) => {
	const state = timers.get(id);
	if (!state || !state.paused) return;
	if (state.remaining <= 0) {
		timers.delete(id);
		toasts = toasts.filter((t) => t.id !== id);
		notify();
		state.onExpire?.();
		return;
	}
	armTimer(id, state);
};

toast.dismiss = (id: string, options?: { silent?: boolean }) => {
	const state = timers.get(id);
	clearTimer(id);
	const existed = toasts.some((t) => t.id === id);
	if (!existed) return;
	toasts = toasts.filter((t) => t.id !== id);
	notify();
	if (!options?.silent) {
		state?.onManualDismiss?.();
	}
};

toast.update = (id: string, patch: ToastOptions) => {
	const { onExpire, onManualDismiss, ...toastPatch } = patch;
	let nextDuration: number | undefined;
	const prevHooks = timers.get(id);
	toasts = toasts.map((t) => {
		if (t.id !== id) return t;
		nextDuration = toastPatch.duration ?? t.duration ?? DEFAULT_DURATION;
		return {
			...t,
			...toastPatch,
			id,
			createdAt: toastPatch.duration === undefined ? t.createdAt : Date.now(),
		};
	});
	notify();
	if (nextDuration !== undefined) {
		scheduleDismiss(id, nextDuration, {
			onExpire: onExpire ?? prevHooks?.onExpire,
			onManualDismiss: onManualDismiss ?? prevHooks?.onManualDismiss,
		});
	}
};

/** Subscribe to toast state changes — used by the Toaster component. */
toast.subscribe = (fn: ToastListener) => {
	listeners.add(fn);
	return () => {
		listeners.delete(fn);
	};
};

/** Read current toasts — used by the Toaster component. */
toast.getToasts = () => toasts;

export { toast };
