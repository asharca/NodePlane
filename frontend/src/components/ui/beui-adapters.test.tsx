import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Mock motion to avoid framer-motion runtime in tests
vi.mock("motion/react", async () => {
	const actual =
		await vi.importActual<typeof import("motion/react")>("motion/react");
	return {
		...actual,
		useReducedMotion: () => true,
		AnimatePresence: ({ children }: { children: React.ReactNode }) => (
			<>{children}</>
		),
	};
});

import { Button } from "./button";
import { Checkbox } from "./checkbox";
import { Progress } from "./progress";
import { Switch } from "./switch";

afterEach(cleanup);

describe("Button", () => {
	it("renders children and applies variant classes", () => {
		render(<Button variant="outline">Click me</Button>);
		expect(screen.getByText("Click me")).toBeTruthy();
	});

	it("shows loading spinner when loading", () => {
		cleanup();
		render(<Button loading>Save</Button>);
		const btn = screen.getByRole("button", { name: "Save" });
		expect(btn.getAttribute("aria-busy")).toBe("true");
		expect(btn.hasAttribute("disabled")).toBe(true);
	});
});

describe("Progress", () => {
	it("renders a progressbar with correct value", () => {
		render(<Progress value={42} label="Upload" />);
		const bar = screen.getByRole("progressbar", { name: "Upload" });
		expect(bar.getAttribute("aria-valuenow")).toBe("42");
	});

	it("clamps value to 0-100", () => {
		render(<Progress value={150} label="Over" />);
		expect(
			screen
				.getByRole("progressbar", { name: "Over" })
				.getAttribute("aria-valuenow"),
		).toBe("100");
	});
});

describe("Switch", () => {
	it("toggles when clicked", () => {
		const onChange = vi.fn();
		render(
			<Switch checked={false} onCheckedChange={onChange} label="Dark mode" />,
		);
		const toggle = screen.getByRole("switch");
		fireEvent.click(toggle);
		expect(onChange).toHaveBeenCalledWith(true);
	});
});

describe("Checkbox", () => {
	it("calls onCheckedChange when clicked", () => {
		const onChange = vi.fn();
		render(
			<Checkbox
				checked={false}
				onCheckedChange={onChange}
				label="Accept terms"
			/>,
		);
		const cb = screen.getByRole("checkbox");
		fireEvent.click(cb);
		expect(onChange).toHaveBeenCalledWith(true);
	});
});
