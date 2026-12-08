import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShareEditorDrawer } from "@/components/gateway/share-editor-drawer";
import type { gateway, subscription } from "@/lib/client.gen";

const createSpy = vi.fn();
const updateSpy = vi.fn();

vi.mock("@/queries", () => ({
	useCreateUserShare: () => ({
		mutate: createSpy,
		isPending: false,
	}),
	useUpdateUserShare: () => ({
		mutate: updateSpy,
		isPending: false,
	}),
}));

vi.mock("sonner", () => ({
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
		sni: "hy2.rhzy.ai",
		skip_cert_verify: false,
		has_default_auth: true,
		up_mbps: 100,
		down_mbps: 500,
		extra_json: "{}",
		enabled: true,
		sort_order: 0,
		created_at: "2026-12-08T00:00:00Z",
		updated_at: "2026-12-08T00:00:00Z",
	},
];

const sampleSubs: subscription.Subscription[] = [];
const sampleAccounts: gateway.ProxyAccountItem[] = [
	{
		source: "s-ui",
		instance: "s-ui",
		account: "common",
		remark: "",
		enabled: true,
		online: true,
		online_count: 1,
		range_upload_bytes: 100,
		range_download_bytes: 200,
		range_total_bytes: 300,
		cumulative_upload_bytes: 1000,
		cumulative_download_bytes: 2000,
		cumulative_total_bytes: 3000,
		last_active_at: "2026-12-08T00:00:00Z",
	},
];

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
				proxyAccounts={sampleAccounts}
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

	it("defaults to relay mode and submits trimmed payload with bound account", () => {
		renderDrawer(true, null);

		expect(screen.getByText("遵义移动-Hy2")).toBeTruthy();

		const nameInput = screen.getByPlaceholderText(/张三手机/);
		fireEvent.change(nameInput, { target: { value: "  测试用户A  " } });

		const accountInput = screen.getByPlaceholderText(/common \/ dusong/);
		fireEvent.change(accountInput, { target: { value: "  common  " } });

		const countriesInput = screen.getByPlaceholderText(/HK, JP, US, SG/);
		fireEvent.change(countriesInput, { target: { value: "hk, jp" } });

		fireEvent.click(screen.getByRole("button", { name: "创建订阅" }));

		expect(createSpy).toHaveBeenCalledTimes(1);
		expect(createSpy.mock.calls[0][0]).toMatchObject({
			name: "测试用户A",
			relay_mode: "relay",
			bound_proxy_account: "common",
			countries: ["HK", "JP"],
			enabled: true,
		});
	});
});
