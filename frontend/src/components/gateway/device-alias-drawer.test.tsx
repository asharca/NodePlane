import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	DeviceAliasDrawer,
	type DeviceAliasTarget,
} from "@/components/gateway/device-alias-drawer";

const mutateSpy = vi.fn();

vi.mock("@/queries", () => ({
	useUpsertDeviceAlias: () => ({
		mutate: mutateSpy,
		isPending: false,
	}),
}));

vi.mock("@/lib/toast", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

function renderDrawer(
	open: boolean,
	target: DeviceAliasTarget | null,
	onOpenChange = vi.fn(),
) {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={qc}>
			<DeviceAliasDrawer
				open={open}
				onOpenChange={onOpenChange}
				target={target}
			/>
		</QueryClientProvider>,
	);
}

describe("DeviceAliasDrawer", () => {
	beforeEach(() => {
		mutateSpy.mockReset();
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
		renderDrawer(false, { ip: "192.168.11.2", customName: "测试机" });
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("prefills custom name, site, and router discovery hints when open", () => {
		renderDrawer(true, {
			ip: "192.168.11.2",
			customName: "贵阳测试机",
			dhcpHostname: "gy-pc-01",
			routerComment: "办公桌面",
			site: "贵阳",
		});

		expect(screen.getByText("192.168.11.2")).toBeTruthy();
		const input = screen.getByPlaceholderText(
			/张三 MacBook Pro/,
		) as HTMLInputElement;
		expect(input.value).toBe("贵阳测试机");
		expect(screen.getByText("路由器备注：办公桌面")).toBeTruthy();
		expect(screen.getByText("DHCP 主机名：gy-pc-01")).toBeTruthy();
	});

	it("submits trimmed alias payload via UpsertDeviceAlias", () => {
		const onOpenChange = vi.fn();
		renderDrawer(
			true,
			{
				ip: "192.168.11.2",
				customName: "原名称",
				site: "贵阳",
			},
			onOpenChange,
		);

		const input = screen.getByPlaceholderText(/张三 MacBook Pro/);
		fireEvent.change(input, { target: { value: "  新设备名称  " } });
		fireEvent.click(screen.getByRole("button", { name: "保存" }));

		expect(mutateSpy).toHaveBeenCalledTimes(1);
		expect(mutateSpy.mock.calls[0][0]).toEqual({
			ip: "192.168.11.2",
			custom_name: "新设备名称",
			site: "贵阳",
		});
	});
});
