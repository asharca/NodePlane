import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/motion/animated-toast-stack", () => ({
	AnimatedToastStack: ({
		position,
	}: {
		toasts: unknown[];
		position: string;
	}) => <div data-testid="toast-stack" data-position={position} />,
}));

// Provide a stable empty array to avoid infinite useSyncExternalStore rerenders
const EMPTY: never[] = [];
vi.mock("@/lib/toast", () => ({
	toast: {
		subscribe: vi.fn(() => () => {}),
		getToasts: vi.fn(() => EMPTY),
		dismiss: vi.fn(),
	},
}));

import { Toaster } from "./toaster";

describe("Toaster", () => {
	it("renders the toast stack at top-center", () => {
		render(<Toaster />);
		const stack = screen.getByTestId("toast-stack");
		expect(stack).toBeTruthy();
		expect(stack.getAttribute("data-position")).toBe("top-center");
	});
});
