import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { gateway } from "@/lib/client.gen";
import { OverseaAccessScreen } from "@/routes/oversea-access";
import { PortalScreen } from "@/routes/portal";

const mockUseMe = vi.fn();
const mockUsePortalMe = vi.fn();
const mockApplyMutate = vi.fn();
const mockToggleMutate = vi.fn();
const mockCancelMutate = vi.fn();
const mockUseAdminOverview = vi.fn();
const mockReviewMutate = vi.fn();

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => () => ({}),
	Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
		<a href={to}>{children}</a>
	),
	useNavigate: () => vi.fn(),
}));

vi.mock("@/lib/theme", () => ({
	useTheme: () => ({ theme: "light", toggle: vi.fn() }),
}));

vi.mock("@/lib/toast", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

vi.mock("@/queries", () => ({
	useMe: () => mockUseMe(),
	useAuthConfig: () => ({
		data: {
			oidc_enabled: true,
			provider_name: "人和 SSO",
			allow_password_login: true,
			allow_registration: false,
			allow_employee_portal: true,
		},
	}),
	usePortalMe: () => mockUsePortalMe(),
	useApplyOverseasAccess: () => ({ mutate: mockApplyMutate, isPending: false }),
	useToggleOverseasAccess: () => ({
		mutate: mockToggleMutate,
		isPending: false,
	}),
	useCancelOverseasRequest: () => ({
		mutate: mockCancelMutate,
		isPending: false,
	}),
	useAdminOverseasOverview: () => mockUseAdminOverview(),
	useAdminReviewOverseasRequest: () => ({
		mutate: mockReviewMutate,
		isPending: false,
	}),
	useAdminUpsertOverseasGrant: () => ({ mutate: vi.fn(), isPending: false }),
	useAdminRevokeOverseasGrant: () => ({ mutate: vi.fn(), isPending: false }),
	useAdminSyncOverseasROS: () => ({ mutate: vi.fn(), isPending: false }),
}));

function renderWithQC(ui: React.ReactElement) {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("Overseas employee portal & admin approval screens", () => {
	beforeEach(() => {
		mockUseMe.mockReturnValue({
			data: {
				user_id: "admin-1",
				username: "admin",
				email: "admin@rhdata.cn",
				display_name: "管理员张三",
				role: "admin",
				auth_provider: "oidc",
			},
		});
		mockUsePortalMe.mockReset();
		mockUsePortalMe.mockReturnValue({
			data: undefined,
			isLoading: false,
			isError: false,
		});
		mockApplyMutate.mockReset();
		mockToggleMutate.mockReset();
		mockCancelMutate.mockReset();
		mockUseAdminOverview.mockReset();
		mockReviewMutate.mockReset();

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

	it("renders application form for unapproved employee and submits apply payload", () => {
		mockUsePortalMe.mockReturnValue({
			data: {
				user: {
					user_id: "u1",
					username: "zhangsan",
					display_name: "张三",
					email: "zhangsan@rhzy.ai",
					role: "user",
				},
				detected_device: {
					ip: "192.168.10.55",
					is_office_lan: true,
					site: "贵阳",
					router_device: "guiyang",
					device_name: "张三 MacBook",
					mac_address: "AA:BB:CC:DD:EE:FF",
				},
				current_grant: null as unknown as gateway.OverseaAccessGrant,
				pending_request: null as unknown as gateway.OverseaAccessRequest,
				my_grants: [],
				my_requests: [],
			} satisfies gateway.PortalMeResponse,
			isLoading: false,
			isError: false,
		});

		renderWithQC(<PortalScreen />);

		expect(screen.getByText("张三 MacBook")).toBeTruthy();
		expect(screen.getByText("仅国内直连（个人节点不拦截）")).toBeTruthy();

		const reasonBox = screen.getByPlaceholderText(/查阅海外技术文档/);
		fireEvent.click(screen.getByLabelText(/遵义服务器/));
		fireEvent.change(reasonBox, {
			target: { value: "需要查 GitHub 文档并连测试库" },
		});
		fireEvent.click(screen.getByRole("button", { name: "提交开通申请" }));

		expect(mockApplyMutate).toHaveBeenCalledTimes(1);
		expect(mockApplyMutate.mock.calls[0][0]).toEqual({
			device_ip: "192.168.10.55",
			device_name: "张三 MacBook",
			duration: "today",
			reason: "需要查 GitHub 文档并连测试库",
			request_oversea: true,
			request_zunyi_server: true,
		});
	});

	it("renders pending state with withdraw button", () => {
		mockUsePortalMe.mockReturnValue({
			data: {
				user: {
					user_id: "u1",
					username: "zhangsan",
					display_name: "张三",
					email: "",
					role: "user",
				},
				detected_device: {
					ip: "10.0.1.8",
					is_office_lan: true,
					site: "遵义",
					router_device: "zhuhailu",
					device_name: "",
					mac_address: "",
				},
				current_grant: null as unknown as gateway.OverseaAccessGrant,
				pending_request: {
					id: "req-123",
					user_id: "u1",
					username: "zhangsan",
					user_display_name: "张三",
					user_email: "",
					device_ip: "10.0.1.8",
					device_name: "",
					mac_address: "",
					site: "遵义",
					router_device: "zhuhailu",
					requested_duration: "2h",
					request_oversea: true,
					request_zunyi_server: false,
					reason: "临时调试",
					status: "pending",
					reviewed_by: "",
					reviewed_by_name: "",
					review_note: "",
					reviewed_at: "",
					created_at: "2026-12-09T06:00:00Z",
					updated_at: "2026-12-09T06:00:00Z",
				},
				my_grants: [],
				my_requests: [],
			} satisfies gateway.PortalMeResponse,
			isLoading: false,
			isError: false,
		});

		renderWithQC(<PortalScreen />);
		expect(screen.getByText("申请审批中")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "撤回申请" }));
		expect(mockCancelMutate).toHaveBeenCalledWith(
			"req-123",
			expect.any(Object),
		);
	});

	it("renders toggle switch for approved device grant", () => {
		mockUsePortalMe.mockReturnValue({
			data: {
				user: {
					user_id: "u1",
					username: "zhangsan",
					display_name: "张三",
					email: "",
					role: "user",
				},
				detected_device: {
					ip: "192.168.10.55",
					is_office_lan: true,
					site: "贵阳",
					router_device: "guiyang",
					device_name: "张三 PC",
					mac_address: "",
				},
				current_grant: {
					id: "grant-1",
					user_id: "u1",
					username: "zhangsan",
					user_display_name: "张三",
					user_email: "",
					device_ip: "192.168.10.55",
					device_name: "张三 PC",
					mac_address: "",
					site: "贵阳",
					router_device: "guiyang",
					grant_mode: "permanent",
					allow_oversea: true,
					enabled: false,
					allow_zunyi_server: true,
					zunyi_server_enabled: false,
					revoked: false,
					expires_at: "",
					session_expires_at: "",
					zunyi_session_expires_at: "",
					approved_by: "admin",
					approved_by_name: "管理员",
					approval_note: "",
					ros_synced: true,
					ros_sync_error: "",
					ros_synced_at: "2026-12-09T06:00:00Z",
					created_at: "2026-12-09T06:00:00Z",
					updated_at: "2026-12-09T06:00:00Z",
				},
				pending_request: null as unknown as gateway.OverseaAccessRequest,
				my_grants: [],
				my_requests: [],
			} satisfies gateway.PortalMeResponse,
			isLoading: false,
			isError: false,
		});

		renderWithQC(<PortalScreen />);
		fireEvent.click(screen.getByRole("button", { name: "开启公司海外节点" }));
		expect(mockToggleMutate).toHaveBeenCalledWith(
			{
				device_ip: "192.168.10.55",
				scope: "oversea",
				enabled: true,
				duration: "today",
			},
			expect.any(Object),
		);

		fireEvent.click(screen.getByRole("button", { name: "开启遵义服务器" }));
		expect(mockToggleMutate).toHaveBeenCalledWith(
			{
				device_ip: "192.168.10.55",
				scope: "zunyi_server",
				enabled: true,
				duration: "today",
			},
			expect.any(Object),
		);
	});

	it("renders Admin OverseaAccessScreen pending requests and approves", () => {
		mockUseAdminOverview.mockReturnValue({
			data: {
				stats: {
					pending_count: 1,
					active_count: 0,
					total_grants: 0,
					failed_syncs: 0,
					ros_ready: true,
				},
				pending_requests: [
					{
						id: "req-999",
						user_id: "u2",
						username: "wangwu",
						user_display_name: "王五",
						user_email: "wangwu@rhzy.ai",
						device_ip: "192.168.11.66",
						device_name: "",
						mac_address: "",
						site: "贵阳",
						router_device: "guiyang",
						requested_duration: "today",
						request_oversea: true,
						request_zunyi_server: true,
						reason: "访问 Claude 并连遵义服务器",
						status: "pending",
						reviewed_by: "",
						reviewed_by_name: "",
						review_note: "",
						reviewed_at: "",
						created_at: "2026-12-09T06:00:00Z",
						updated_at: "2026-12-09T06:00:00Z",
					},
				],
				recent_requests: [],
				grants: [],
				audit_logs: [],
			} satisfies gateway.AdminOverseasOverviewResponse,
			isLoading: false,
			isError: false,
		});

		renderWithQC(<OverseaAccessScreen />);
		expect(screen.getByText("王五")).toBeTruthy();
		expect(screen.getByText("192.168.11.66")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "批准并同步" }));
		expect(mockReviewMutate).toHaveBeenCalledWith(
			{
				id: "req-999",
				params: {
					approve: true,
					duration: "",
					note: "",
					grant_oversea: true,
					grant_zunyi_server: true,
				},
			},
			expect.any(Object),
		);
	});

	it("allows admin to add/apply machine attributed to the current admin", () => {
		mockUsePortalMe.mockReturnValue({
			data: {
				user: {
					user_id: "admin-1",
					username: "admin",
					display_name: "管理员张三",
					email: "admin@rhdata.cn",
					role: "admin",
				},
				detected_device: {
					ip: "192.168.10.107",
					is_office_lan: true,
					site: "贵阳",
					router_device: "guiyang",
					device_name: "管理员 Mac",
					mac_address: "",
				},
				current_grant: null as unknown as gateway.OverseaAccessGrant,
				pending_request: null as unknown as gateway.OverseaAccessRequest,
				my_grants: [],
				my_requests: [],
			} satisfies gateway.PortalMeResponse,
			isLoading: false,
			isError: false,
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
			isLoading: false,
			isError: false,
		});

		renderWithQC(<OverseaAccessScreen />);

		fireEvent.click(
			screen.getAllByRole("button", { name: "申请 / 添加机器" })[0],
		);
		expect(screen.getByText(/机器归属管理员：管理员张三/)).toBeTruthy();

		fireEvent.change(screen.getByPlaceholderText(/例如 192.168.10.55/), {
			target: { value: "10.0.10.88" },
		});
		fireEvent.change(screen.getByPlaceholderText(/我的工作机/), {
			target: { value: "遵义测试服务器" },
		});
		fireEvent.change(screen.getByPlaceholderText(/简要说明需要开通/), {
			target: { value: "调试镜像拉取" },
		});

		fireEvent.click(
			screen.getByRole("button", { name: "提交申请（归属本人）" }),
		);
		expect(mockApplyMutate).toHaveBeenCalledWith(
			{
				device_ip: "10.0.10.88",
				device_name: "遵义测试服务器",
				duration: "today",
				reason: "调试镜像拉取",
				request_oversea: true,
				request_zunyi_server: false,
			},
			expect.any(Object),
		);
	});
});
