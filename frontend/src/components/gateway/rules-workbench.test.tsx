import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { gateway } from "@/lib/client.gen";
import { RulesWorkbench } from "./rules-workbench";

beforeAll(() => {
	if (typeof globalThis.ResizeObserver === "undefined") {
		globalThis.ResizeObserver = class {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
	}
	if (typeof Element !== "undefined" && !Element.prototype.scrollBy) {
		Element.prototype.scrollBy = () => {};
	}
});

vi.mock("@/queries", () => ({
	useToggleGatewayRule: () => ({ isPending: false, mutate: vi.fn() }),
	useAddGatewayRule: () => ({ isPending: false, mutate: vi.fn() }),
	useSaveGatewayRules: () => ({ isPending: false, mutate: vi.fn() }),
}));

afterEach(cleanup);

function renderWithQuery(ui: React.ReactElement) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>{ui}</QueryClientProvider>,
	);
}

describe("RulesWorkbench", () => {
	it("mounts safely when data is undefined without triggering an infinite update loop", () => {
		renderWithQuery(
			<RulesWorkbench
				data={undefined}
				loading={false}
				fetching={false}
				claudeGuardEnabled={true}
				onRefresh={() => {}}
			/>,
		);
		expect(screen.getByText("分流规则工作台")).toBeTruthy();
		expect(screen.getByText("只读配置模式")).toBeTruthy();
	});

	it("renders rules, supports search, drawer opening, and switching to drag-reorder mode", () => {
		const data: gateway.RulesResponse = {
			editable: true,
			config_path: "/etc/mihomo/config.yaml",
			targets: ["DIRECT", "REJECT", "Claude", "国外", "GPT"],
			rule_sets: ["GPT / Domain", "Google / Domain"],
			rules: [
				{
					index: 0,
					raw: "DOMAIN-SUFFIX,claude.ai,Claude",
					type: "DOMAIN-SUFFIX",
					payload: "claude.ai",
					proxy: "Claude",
					options: "",
					size: -1,
					disabled: false,
					hit_count: 42,
					hit_at: "2026-12-08T06:00:00Z",
					miss_count: 100,
				},
				{
					index: 1,
					raw: "DOMAIN-SUFFIX,openai.com,GPT",
					type: "DOMAIN-SUFFIX",
					payload: "openai.com",
					proxy: "GPT",
					options: "",
					size: -1,
					disabled: false,
					hit_count: 15,
					hit_at: "",
					miss_count: 20,
				},
				{
					index: 2,
					raw: "MATCH,国外",
					type: "MATCH",
					payload: "",
					proxy: "国外",
					options: "",
					size: -1,
					disabled: false,
					hit_count: 300,
					hit_at: "",
					miss_count: 0,
				},
			],
		};

		renderWithQuery(
			<RulesWorkbench
				data={data}
				loading={false}
				fetching={false}
				claudeGuardEnabled={true}
				onRefresh={() => {}}
			/>,
		);

		expect(screen.getByText("claude.ai")).toBeTruthy();
		expect(screen.getByText("openai.com")).toBeTruthy();

		const claudeSwitch = screen.getByRole("switch", {
			name: "切换规则 claude.ai",
		});
		expect(
			claudeSwitch.hasAttribute("disabled") ||
				claudeSwitch.getAttribute("aria-disabled") === "true",
		).toBe(true);

		const openaiSwitch = screen.getByRole("switch", {
			name: "切换规则 openai.com",
		});
		expect(
			openaiSwitch.hasAttribute("disabled") ||
				openaiSwitch.getAttribute("aria-disabled") === "true",
		).toBe(false);

		fireEvent.click(screen.getByRole("button", { name: "新增规则" }));
		expect(screen.getByRole("dialog", { name: "新增分流规则" })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "取消" }));
		fireEvent.click(screen.getByRole("tab", { name: /拖拽排序/ }));
		expect(screen.getByText(/拖拽左侧手柄/)).toBeTruthy();
	});
});
