import {
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocsScreen } from "@/routes/docs";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
	Link: ({
		children,
		to,
	}: {
		children: React.ReactNode;
		to: string;
	}) => <a href={to}>{children}</a>,
	useNavigate: () => vi.fn(),
}));

vi.mock("@/lib/theme", () => ({
	useTheme: () => ({ theme: "light", toggle: vi.fn() }),
}));

vi.mock("@/lib/auth", () => ({
	isAuthenticated: () => false,
}));

vi.mock("sonner", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

describe("NodePlane public /docs screen", () => {
	beforeEach(() => {
		if (!window.scrollTo) {
			window.scrollTo = () => {};
		} else {
			vi.spyOn(window, "scrollTo").mockImplementation(() => {});
		}
		if (!globalThis.ResizeObserver) {
			globalThis.ResizeObserver = class {
				observe() {}
				unobserve() {}
				disconnect() {}
			};
		}
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("renders overview page, sidebar groups, index tables, and right TOC", () => {
		render(<DocsScreen />);

		expect(
			screen.getByRole("heading", { level: 1, name: "NodePlane 使用文档" }),
		).toBeTruthy();
		expect(screen.getByText("本页目录")).toBeTruthy();
		expect(
			screen.getByRole("heading", { level: 2, name: "文档站与快速入口" }),
		).toBeTruthy();
		const nav = screen.getByRole("navigation", { name: "文档目录" });
		expect(within(nav).getByText("自助门户快速开始")).toBeTruthy();
	});

	it("switches topics from sidebar and updates prev/next links", () => {
		const onSelectTopic = vi.fn();
		render(<DocsScreen onSelectTopic={onSelectTopic} />);

		const nav = screen.getByRole("navigation", { name: "文档目录" });
		fireEvent.click(
			within(nav).getByRole("button", { name: "自助门户快速开始" }),
		);

		expect(onSelectTopic).toHaveBeenCalledWith("portal-quickstart");
		expect(
			screen.getByRole("heading", { level: 1, name: "自助门户快速开始" }),
		).toBeTruthy();
		expect(screen.getByText("上一页")).toBeTruthy();
		expect(screen.getByText("下一页")).toBeTruthy();
	});

	it("filters sidebar pages via instant search input", () => {
		render(<DocsScreen />);

		const searchInput = screen.getByPlaceholderText("搜索文档...");
		fireEvent.change(searchInput, { target: { value: "Claude" } });

		const nav = screen.getByRole("navigation", { name: "文档目录" });
		expect(within(nav).getByText("节点分组、测速与自定义分流")).toBeTruthy();
		expect(within(nav).queryByText("自助门户快速开始")).toBeNull();
	});

	it("copies current page markdown to clipboard", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText },
			configurable: true,
		});

		render(<DocsScreen />);
		fireEvent.click(screen.getByRole("button", { name: /复制 Markdown/ }));

		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText.mock.calls[0][0]).toContain("# NodePlane 使用文档");
	});
});
