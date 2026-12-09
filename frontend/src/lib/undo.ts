/**
 * Undo-first deferred commit engine ("撤销优于确认").
 *
 * Applies an optimistic UI change immediately, shows an interactive toast
 * with a countdown progress bar + Undo button (also bound to Cmd/Ctrl+Z),
 * and commits the backend mutation once the undo window closes.
 *
 * If the user clicks Undo or presses Cmd/Ctrl+Z within the window, the
 * backend mutation is never sent and the optimistic UI change is reverted.
 * If the backend mutation fails at commit time, the UI rolls back cleanly.
 */

import { isApiError } from "@/lib/client";
import { toast } from "@/lib/toast";

export interface UndoableActionOptions {
	/** Primary toast title shown immediately (e.g. "已删除定时任务"). */
	title: string;
	/** Optional subtitle explaining consequence or undo window. */
	description?: string;
	/** Label on the undo button. Defaults to "撤销". */
	undoLabel?: string;
	/** Toast title shown briefly after a successful undo. */
	undoneTitle?: string;
	/** Fallback error title when backend commit fails. */
	errorTitle?: string;
	/** Duration (ms) before backend commit fires. Default 5500ms. */
	durationMs?: number;
	/** Applied synchronously before toast appears. */
	onOptimistic: () => void;
	/** Restores UI state when undone OR when commit rejects. */
	onUndo: () => void;
	/** Executes the real backend mutation once the undo window finishes. */
	onCommit: () => Promise<unknown> | unknown;
	/** Optional callback after commit succeeds. */
	onCommitted?: () => void;
}

interface PendingEntry {
	id: string;
	undo: () => void;
	commit: () => void;
}

const pendingStack: PendingEntry[] = [];
let pageHideInstalled = false;

function ensurePageHideListener() {
	if (pageHideInstalled || typeof window === "undefined") return;
	pageHideInstalled = true;
	window.addEventListener("pagehide", () => {
		flushPendingUndoables();
	});
}

function removeFromStack(id: string) {
	const idx = pendingStack.findIndex((entry) => entry.id === id);
	if (idx >= 0) pendingStack.splice(idx, 1);
}

/**
 * Flush all pending undoable commits immediately (e.g. before page unload).
 */
export function flushPendingUndoables(): void {
	const entries = pendingStack.splice(0, pendingStack.length);
	for (const entry of entries) {
		entry.commit();
	}
}

/**
 * Undo the most recently scheduled undoable action.
 * Returns true if an active undoable action was reverted.
 */
export function undoLatest(): boolean {
	const entry = pendingStack[pendingStack.length - 1];
	if (!entry) return false;
	entry.undo();
	return true;
}

export function hasPendingUndo(): boolean {
	return pendingStack.length > 0;
}

export function scheduleUndoableAction(options: UndoableActionOptions): {
	undo: () => void;
	commitNow: () => void;
} {
	const {
		title,
		description,
		undoLabel = "撤销",
		undoneTitle = "已撤销操作",
		errorTitle = "操作未能生效，已自动恢复",
		durationMs = 5500,
		onOptimistic,
		onUndo,
		onCommit,
		onCommitted,
	} = options;

	ensurePageHideListener();

	let settled = false;
	let toastId = "";

	const runCommit = () => {
		if (settled) return;
		settled = true;
		removeFromStack(toastId);
		toast.dismiss(toastId, { silent: true });
		Promise.resolve()
			.then(() => onCommit())
			.then(() => {
				onCommitted?.();
			})
			.catch((err) => {
				onUndo();
				toast.error(isApiError(err) ? err.message : errorTitle);
			});
	};

	const runUndo = () => {
		if (settled) return;
		settled = true;
		removeFromStack(toastId);
		toast.dismiss(toastId, { silent: true });
		onUndo();
		toast.info(undoneTitle, { duration: 2400 });
	};

	// 1. Apply optimistic UI state immediately
	onOptimistic();

	// 2. Display countdown toast with Undo action
	toastId = toast(title, {
		description: description ?? "倒计时结束前可点击“撤销”恢复",
		status: "info",
		duration: durationMs,
		showProgress: true,
		action: {
			label: undoLabel,
			onClick: () => runUndo(),
		},
		onExpire: () => runCommit(),
		onManualDismiss: () => runCommit(),
	});

	pendingStack.push({
		id: toastId,
		undo: runUndo,
		commit: runCommit,
	});

	return {
		undo: runUndo,
		commitNow: runCommit,
	};
}
