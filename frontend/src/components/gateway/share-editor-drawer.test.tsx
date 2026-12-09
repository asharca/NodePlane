import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShareEditorDrawer } from "@/components/gateway/share-editor-drawer";
import type { gateway, subscription } from "@/lib/client.gen";

const createSpy = vi.fn();
const updateSpy = vi.fn();

const sampleAvailableNodes: gateway.AvailableNodeItem[] = [
	{
		name: "youyun | 🇭🇰 香港-01",
		raw_name: "香港-01",
		sub_name: "youyun",
		country: "HK",
		speed_kbps: 5120,
		latency_ms: 42,
		unlocked_platforms: ["netflix"],
	},
	{
		name: "CF | 🇺🇸 美国-Claude",
		raw_name: "美国-Claude",
		sub_name: "CF",
		country: "US",
		speed_kbps: 2048,
		latency_ms: 145,
		unlocked_platforms: ["claude", "openai"],
	},
];

vi.mock("@/queries", () => ({
	useCreateUserShare: () => ({
		mutate: createSpy,
		isPending: false,
	}),
	useUpdateUserShare: () => ({
		mutate: updateSpy,
		isPending: false,
	}),
	useGatewayAvailableNodes: () => ({
		data: { nodes: sampleAvailableNodes },
		isLoading: false,
	}),
}));

vi.mock("@/lib/toast", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

const sampleRelays: gateway.RelayEntryItem[] = [
	{
		id: "r1",
		name: "遵义移动-Hy2",
		protocol: "hysteria2",
		server: "218.201.210.211",
		port: 11443,
		sni: "oversea.rhdata.cn",
		skip_cert_verify: false,
		has_default_auth: false,
		up_mbps: 0,
		down_mbps: 0,
		extra_json: "{}",
		enabled: true,
		sort_order: 0,
		created_at: "2026-12-08T00:00:00Z",
		updated_at: "2026-12-08T00:00:00Z",
	},
];

const sampleSubs: subscription.Subscription[] = [];

function renderDrawer(
	open: boolean,
	share: gateway.UserShareItem | null = null,
) {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={qc}>
			<ShareEditorDrawer
				open={open}
				onOpenChange={vi.fn()}
				share={share}
				relays={sampleRelays}
				subscriptions={sampleSubs}
			/>
		</QueryClientProvider>,
	);
}

describe("ShareEditorDrawer", () => {
	beforeEach(() => {
		createSpy.mockReset();
		updateSpy.mockReset();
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
	});

	it("does not render dialog content when closed", () => {
		renderDrawer(false, null);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("defaults to unassigned none mode with allow_all_nodes=false", () => {
		renderDrawer(true, null);

		// Advanced settings collapsed by default
		expect(screen.queryByLabelText("关联统计账号")).toBeNull();
		expect(screen.getByText(/仅保留该用户原有的 Celerity/)).toBeTruthy();

		const nameInput = screen.getByPlaceholderText(/张三/);
		fireEvent.change(nameInput, { target: { value: "  未分配用户  " } });
		fireEvent.click(screen.getByRole("button", { name: "创建用户" }));

		expect(createSpy).toHaveBeenCalledTimes(1);
		expect(createSpy.mock.calls[0][0]).toMatchObject({
			name: "未分配用户",
			relay_mode: "relay",
			allow_all_nodes: false,
			countries: [],
			selected_nodes: [],
			enabled: true,
		});
	});

	it("supports rule-based region selection while keeping advanced options collapsed", () => {
		renderDrawer(true, null);

		const nameInput = screen.getByPlaceholderText(/张三/);
		fireEvent.change(nameInput, { target: { value: "  测试用户A  " } });
		fireEvent.click(screen.getByRole("button", { name: "按订阅/地区" }));
		fireEvent.click(screen.getByRole("button", { name: "香港 (HK)" }));
		fireEvent.click(screen.getByRole("button", { name: "创建用户" }));

		expect(createSpy).toHaveBeenCalledTimes(1);
		expect(createSpy.mock.calls[0][0]).toMatchObject({
			name: "测试用户A",
			relay_mode: "relay",
			allow_all_nodes: false,
			countries: ["HK"],
			selected_nodes: [],
			enabled: true,
		});
	});

	it("allows picking specific nodes directly in manual mode", () => {
		renderDrawer(true, null);

		const nameInput = screen.getByPlaceholderText(/张三/);
		fireEvent.change(nameInput, { target: { value: "指定节点用户" } });
		fireEvent.click(screen.getByRole("button", { name: /勾选具体节点/ }));

		expect(screen.getByText("youyun | 🇭🇰 香港-01")).toBeTruthy();
		fireEvent.click(screen.getByText("youyun | 🇭🇰 香港-01"));
		fireEvent.click(screen.getByRole("button", { name: "创建用户" }));

		expect(createSpy).toHaveBeenCalledTimes(1);
		expect(createSpy.mock.calls[0][0]).toMatchObject({
			name: "指定节点用户",
			relay_mode: "relay",
			selected_nodes: ["youyun | 🇭🇰 香港-01"],
			countries: [],
		});
	});
});
