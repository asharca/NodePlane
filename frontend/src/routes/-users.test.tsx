import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { auth, gateway } from "@/lib/client.gen";
import { UsersScreen } from "@/routes/users";

const mockUseMe = vi.fn();
const mockUseAdminUsers = vi.fn();
const mockUseAdminOverview = vi.fn();
const mockUpdateRoleMutate = vi.fn();

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
	Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
		<a href={to}>{children}</a>
	),
}));

vi.mock("@/lib/toast", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

vi.mock("@/queries", () => ({
	useMe: () => mockUseMe(),
	useAdminUsers: () => mockUseAdminUsers(),
	useAdminOverseasOverview: () => mockUseAdminOverview(),
	useAdminUpdateUserRole: () => ({
		mutate: mockUpdateRoleMutate,
		isPending: false,
	}),
}));

function renderWithQC(ui: React.ReactElement) {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const SAMPLE_USERS: auth.AdminUsersResponse = {
	total: 3,
	admin_count: 1,
	users: [
		{
			id: "u-env-admin",
			username: "admin",
			email: "boss@rhdata.cn",
			display_name: "超级管理员",
			role: "admin",
			role_source: "auto",
			auth_provider: "oidc",
			is_env_admin: true,
			created_at: "2026-09-05T02:58:10Z",
		},
		{
			id: "u-emp-1",
			username: "zhangsan",
			email: "zhangsan@rhdata.cn",
			display_name: "张三",
			role: "user",
			role_source: "auto",
			auth_provider: "oidc",
			is_env_admin: false,
			created_at: "2026-12-09T08:00:00Z",
		},
		{
			id: "u-emp-2",
			username: "lisi",
			email: "lisi@rhdata.cn",
			display_name: "李四",
			role: "user",
			role_source: "auto",
			auth_provider: "oidc",
			is_env_admin: false,
			created_at: "2026-12-09T09:00:00Z",
		},
	],
};

describe("UsersScreen", () => {
	beforeEach(() => {
		mockUseMe.mockReturnValue({
			data: {
				user_id: "u-env-admin",
				username: "admin",
				email: "boss@rhdata.cn",
				display_name: "超级管理员",
				role: "admin",
				auth_provider: "oidc",
			},
		});
		mockUseAdminUsers.mockReturnValue({
			data: SAMPLE_USERS,
			isLoading: false,
			isError: false,
			isFetching: false,
			refetch: vi.fn(),
		});
		mockUseAdminOverview.mockReturnValue({
			data: {
				stats: {
					pending_count: 0,
					active_count: 0,
					total_grants: 0,
					failed_syncs: 0,
					ros_ready: true,
				},
				pending_requests: [],
				recent_requests: [],
				grants: [],
				audit_logs: [],
			} satisfies gateway.AdminOverseasOverviewResponse,
		});
		mockUpdateRoleMutate.mockReset();

		if (!globalThis.ResizeObserver) {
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

	afterEach(() => {
		cleanup();
	});

	it("renders users, filters by search, and promotes an employee to admin", () => {
		renderWithQC(<UsersScreen />);

		expect(screen.getByText("超级管理员")).toBeTruthy();
		expect(screen.getByText("当前登录账号不可自降级")).toBeTruthy();
		expect(screen.getByText("张三")).toBeTruthy();
		expect(screen.getByText("李四")).toBeTruthy();

		const searchInput = screen.getByPlaceholderText(/搜索姓名/);
		fireEvent.change(searchInput, { target: { value: "张三" } });
		expect(screen.getByText("张三")).toBeTruthy();
		expect(screen.queryByText("李四")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "设为管理员" }));
		expect(screen.getAllByText("确认设为管理员").length).toBeGreaterThanOrEqual(
			1,
		);

		fireEvent.click(screen.getByRole("button", { name: "确认设为管理员" }));
		expect(mockUpdateRoleMutate).toHaveBeenCalledWith(
			{ id: "u-emp-1", role: "admin" },
			expect.any(Object),
		);
	});
});
