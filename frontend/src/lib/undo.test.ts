import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "./toast";
import {
	flushPendingUndoables,
	scheduleUndoableAction,
	undoLatest,
} from "./undo";

describe("scheduleUndoableAction", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		for (const t of toast.getToasts()) {
			toast.dismiss(t.id, { silent: true });
		}
	});

	afterEach(() => {
		flushPendingUndoables();
		for (const t of toast.getToasts()) {
			toast.dismiss(t.id, { silent: true });
		}
		vi.useRealTimers();
	});

	it("applies optimistic change immediately and commits after duration elapses", async () => {
		const onOptimistic = vi.fn();
		const onUndo = vi.fn();
		const onCommit = vi.fn().mockResolvedValue(undefined);
		const onCommitted = vi.fn();

		scheduleUndoableAction({
			title: "已删除定时任务",
			durationMs: 5000,
			onOptimistic,
			onUndo,
			onCommit,
			onCommitted,
		});

		expect(onOptimistic).toHaveBeenCalledTimes(1);
		expect(onCommit).not.toHaveBeenCalled();
		expect(toast.getToasts().length).toBe(1);
		expect(toast.getToasts()[0].showProgress).toBe(true);

		await vi.advanceTimersByTimeAsync(5000);

		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommitted).toHaveBeenCalledTimes(1);
		expect(onUndo).not.toHaveBeenCalled();
	});

	it("reverts optimistic change and skips commit when undone", async () => {
		const onOptimistic = vi.fn();
		const onUndo = vi.fn();
		const onCommit = vi.fn();

		scheduleUndoableAction({
			title: "已删除规则",
			durationMs: 5000,
			onOptimistic,
			onUndo,
			onCommit,
		});

		expect(undoLatest()).toBe(true);
		expect(onUndo).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(6000);
		await Promise.resolve();
		expect(onCommit).not.toHaveBeenCalled();
	});

	it("rolls back via onUndo if commit rejects", async () => {
		const onOptimistic = vi.fn();
		const onUndo = vi.fn();
		const onCommit = vi.fn().mockRejectedValue(new Error("boom"));

		scheduleUndoableAction({
			title: "已删除用户",
			durationMs: 3000,
			onOptimistic,
			onUndo,
			onCommit,
		});

		await vi.advanceTimersByTimeAsync(3000);

		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onUndo).toHaveBeenCalledTimes(1);
	});
});
