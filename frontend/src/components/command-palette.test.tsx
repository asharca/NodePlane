import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "@/components/command-palette";
import { usePageCommands } from "@/lib/shortcuts";

const navigateMock = vi.fn();

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigateMock,
}));

vi.mock("@/lib/theme", () => ({
	useTheme: () => ({ theme: "light", toggle: vi.fn() }),
}));

vi.mock("@/queries", () => ({
	useSubscriptions: () => ({
		data: {
			subscriptions: [
				{
					id: "sub-hk",
					name: "香港主力节点",
					kind: "subscription",
					url: "https://sub.example.com/feed",
					enabled: true,
				},
			],
		},
	}),
	useGatewayConfig: () => ({
		data: { config: { celerity_panel_url: "" } },
	}),
	useRefreshGatewayProviders: () => ({
		mutate: vi.fn(),
		isPending: false,
	}),
}));

function Harness({
	open,
	onOpenChange,
	onRunCtx,
}: {
	open: boolean;
	onOpenChange: (v: boolean) => void;
	onRunCtx: () => void;
}) {
	usePageCommands("test-page", [
		{
			id: "ctx-action",
			label: "新建节点分组",
			description: "上下文快捷指令",
			keywords: ["create"],
			run: onRunCtx,
		},
	]);

	return (
		<CommandPalette
			open={open}
			onOpenChange={onOpenChange}
			onToggleSidebar={vi.fn()}
			currentPageLabel="节点分组"
		/>
	);
}

describe("CommandPalette", () => {
	beforeEach(() => {
		navigateMock.mockReset();
		if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
			Element.prototype.scrollIntoView = () => {};
		}
	});

	afterEach(cleanup);

	it("renders context commands and live node groups, filters, and executes on click", async () => {
		const onOpenChange = vi.fn();
		const onRunCtx = vi.fn();
		const qc = new QueryClient();

		render(
			<QueryClientProvider client={qc}>
				<Harness open onOpenChange={onOpenChange} onRunCtx={onRunCtx} />
			</QueryClientProvider>,
		);

		expect(screen.getByText("当前页面 · 节点分组")).toBeTruthy();
		expect(screen.getByText("新建节点分组")).toBeTruthy();
		expect(screen.getByText("香港主力节点")).toBeTruthy();

		const input = screen.getByLabelText("搜索指令");
		fireEvent.change(input, { target: { value: "香港主力" } });
		expect(screen.queryByText("新建节点分组")).toBeNull();
		expect(screen.getByText("香港主力节点")).toBeTruthy();

		fireEvent.click(screen.getByText("香港主力节点"));
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});
});
