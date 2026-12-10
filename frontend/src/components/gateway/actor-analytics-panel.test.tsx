import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActorAnalyticsPanel } from "@/components/gateway/actor-analytics-panel";
import { LiveActivityPanel } from "@/components/gateway/live-activity-panel";
import type { gateway } from "@/lib/client.gen";

const mockUseTrafficActors = vi.fn();
const mockUseTrafficActorDetail = vi.fn();
const mockUseTrafficLiveActivity = vi.fn();

vi.mock("@/queries", () => ({
	useTrafficActors: (...args: unknown[]) => mockUseTrafficActors(...args),
	useTrafficActorDetail: (...args: unknown[]) =>
		mockUseTrafficActorDetail(...args),
	useTrafficLiveActivity: (...args: unknown[]) =>
		mockUseTrafficLiveActivity(...args),
}));

function renderWithQueryClient(ui: React.ReactElement) {
	const qc = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

function makeRichActorsAndDetail() {
	const offlineActor = {
		kind: "proxy_account",
		key: "dusong",
		display_name: "杜松",
		site: "",
		online: false,
		online_count: 0,
		current_host: "",
		current_brand: "",
		range_bytes: 1024 * 1024,
		range_hits: 12,
		last_active_at: "2026-12-09T05:00:00Z",
		client_ips: [],
		top_categories: ["开发"],
	} as gateway.ActorSummary;

	const onlineActor = {
		kind: "lan_device",
		key: "192.168.10.55",
		display_name: "张工 · MacBook Pro",
		site: "贵阳",
		online: true,
		online_count: 14,
		current_host: "claude.ai",
		current_brand: "Claude / Anthropic",
		range_bytes: 1_800_000_000,
		range_hits: 420,
		last_active_at: "2026-12-09T08:25:00Z",
		client_ips: ["192.168.10.55"],
		top_categories: ["AI", "开发"],
	} as gateway.ActorSummary;

	const detail = {
		range: "24h",
		actor: onlineActor,
		live_sessions: [
			{
				actor_kind: "lan_device",
				actor_key: "192.168.10.55",
				actor_name: "张工 · MacBook Pro",
				actor_site: "贵阳",
				host: "claude.ai",
				brand: "Claude / Anthropic",
				category: "AI",
				outbound: "静态住宅ip",
				rule_group: "Claude",
				network: "tcp",
				port: "443",
				upload: 420 * 1024,
				download: 38 * 1024 * 1024,
				hits: 24,
				started_at: "2026-12-09T08:00:00Z",
				last_seen_at: "2026-12-09T08:25:00Z",
				source_ip: "192.168.10.55",
				instances: [],
			},
		],
		categories: [
			{ category: "AI", hits: 200, bytes: 800_000_000, pct: 55.0 },
			{ category: "开发", hits: 150, bytes: 650_000_000, pct: 45.0 },
		],
		hourly_heatmap: [
			{ hour: 9, hits: 85, bytes: 200_000_000 },
			{ hour: 14, hits: 140, bytes: 450_000_000 },
		],
		top_sites: [
			{
				host: "claude.ai",
				brand: "Claude / Anthropic",
				category: "AI",
				hits: 120,
				upload_bytes: 20_000_000,
				download_bytes: 400_000_000,
				total_bytes: 420_000_000,
				last_seen_at: "2026-12-09T08:25:00Z",
			},
			{
				host: "api.anthropic.com",
				brand: "Claude / Anthropic",
				category: "AI",
				hits: 80,
				upload_bytes: 10_000_000,
				download_bytes: 370_000_000,
				total_bytes: 380_000_000,
				last_seen_at: "2026-12-09T08:20:00Z",
			},
			{
				host: "github.com",
				brand: "GitHub",
				category: "开发",
				hits: 150,
				upload_bytes: 50_000_000,
				download_bytes: 600_000_000,
				total_bytes: 650_000_000,
				last_seen_at: "2026-12-09T08:10:00Z",
			},
		],
		ip_trail: [
			{
				ip: "192.168.10.55",
				region: "贵阳",
				is_public: false,
				active: true,
				first_seen: "",
				last_seen: "2026-12-09T08:25:00Z",
				instances: [],
			},
		],
	} as gateway.ActorDetailResponse;

	return { offlineActor, onlineActor, detail };
}

describe("Traffic actor analytics & live activity panels", () => {
	beforeEach(() => {
		mockUseTrafficActors.mockReset();
		mockUseTrafficActorDetail.mockReset();
		mockUseTrafficLiveActivity.mockReset();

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

	it("renders ActorAnalyticsPanel without crashing when optional-in-practice arrays are omitted", () => {
		// Simulate backend omitempty payload (missing top_categories, client_ips, instances).
		const dusongActor = {
			kind: "proxy_account",
			key: "dusong",
			display_name: "杜松",
			site: "",
			online: false,
			online_count: 0,
			current_host: "",
			current_brand: "",
			range_bytes: 1024 * 1024,
			range_hits: 0,
			last_active_at: "2026-12-09T05:00:00Z",
		} as unknown as gateway.ActorSummary;

		const lanActor = {
			kind: "lan_device",
			key: "192.168.11.2",
			display_name: "办公室台式机",
			site: "贵阳",
			online: true,
			online_count: 1,
			current_host: "claude.ai",
			current_brand: "Claude / Anthropic",
			range_bytes: 2048,
			range_hits: 3,
			last_active_at: "2026-12-09T05:30:00Z",
			client_ips: [],
			top_categories: ["AI"],
		} as gateway.ActorSummary;

		const lanDetail = {
			range: "24h",
			actor: lanActor,
			live_sessions: [
				{
					actor_kind: "lan_device",
					actor_key: "192.168.11.2",
					actor_name: "办公室台式机",
					actor_site: "贵阳",
					host: "claude.ai",
					brand: "Claude / Anthropic",
					category: "AI",
					outbound: "",
					rule_group: "AI",
					network: "tcp",
					port: "443",
					upload: 100,
					download: 200,
					hits: 1,
					started_at: "2026-12-09T05:30:00Z",
					last_seen_at: "2026-12-09T05:30:00Z",
					source_ip: "192.168.11.2",
				} as unknown as gateway.LiveActivityItem,
			],
			top_sites: [],
			categories: [],
			hourly_heatmap: [],
			ip_trail: [
				{
					ip: "192.168.11.2",
					region: "贵阳",
					is_public: false,
					active: true,
					first_seen: "",
					last_seen: "2026-12-09T05:30:00Z",
				} as unknown as gateway.IPTrailEntry,
			],
		} as gateway.ActorDetailResponse;

		mockUseTrafficActors.mockReturnValue({
			data: { range: "24h", actors: [dusongActor, lanActor] },
			isLoading: false,
			isError: false,
		});
		mockUseTrafficActorDetail.mockReturnValue({
			data: lanDetail,
			isLoading: false,
			isError: false,
		});

		renderWithQueryClient(
			<ActorAnalyticsPanel
				range="24h"
				selectedActor={{ kind: "lan_device", key: "192.168.11.2" }}
				onSelectActor={vi.fn()}
			/>,
		);

		expect(screen.getByText("杜松")).toBeTruthy();
		expect(screen.getByText("dusong")).toBeTruthy();
		expect(screen.getAllByText("办公室台式机").length).toBeGreaterThan(0);
		expect(screen.getAllByText("192.168.11.2").length).toBeGreaterThan(0);
	});

	it("renders LiveActivityPanel without crashing when outbound is empty and instances is omitted", () => {
		const liveItem = {
			actor_kind: "lan_device",
			actor_key: "192.168.11.2",
			actor_name: "测试主机",
			actor_site: "贵阳",
			host: "openai.com",
			brand: "ChatGPT / OpenAI",
			category: "AI",
			outbound: "",
			rule_group: "",
			network: "",
			port: "",
			upload: 0,
			download: 0,
			hits: 4,
			started_at: "2026-12-09T05:30:00Z",
			last_seen_at: "2026-12-09T05:30:00Z",
			source_ip: "192.168.11.2",
		} as unknown as gateway.LiveActivityItem;

		mockUseTrafficLiveActivity.mockReturnValue({
			data: {
				items: [liveItem],
				sources_status: [
					{
						source: "mihomo",
						label: "Mihomo 网关",
						available: true,
						detail: "1 活跃连接",
					},
				],
				updated_at: "2026-12-09T05:30:00Z",
			},
			isLoading: false,
		});

		renderWithQueryClient(<LiveActivityPanel />);

		expect(screen.getByText("实时动态 · 正在访问")).toBeTruthy();
		expect(screen.getByText("Mihomo 网关")).toBeTruthy();
	});

	it("filters actor list via online-only toggle and restores all actors", () => {
		const { offlineActor, onlineActor, detail } = makeRichActorsAndDetail();
		mockUseTrafficActors.mockReturnValue({
			data: { range: "24h", actors: [onlineActor, offlineActor] },
			isLoading: false,
			isError: false,
		});
		mockUseTrafficActorDetail.mockReturnValue({
			data: detail,
			isLoading: false,
			isError: false,
		});

		renderWithQueryClient(
			<ActorAnalyticsPanel
				range="24h"
				selectedActor={{ kind: "lan_device", key: "192.168.10.55" }}
				onSelectActor={vi.fn()}
			/>,
		);

		expect(screen.getByText("杜松")).toBeTruthy();
		expect(screen.getByText("显示 2 / 2")).toBeTruthy();

		const onlineToggle = screen.getByRole("button", { name: /在线 1/ });
		fireEvent.click(onlineToggle);

		expect(screen.queryByText("杜松")).toBeNull();
		expect(screen.getByText("显示 1 / 2")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "显示全部" }));
		expect(screen.getByText("杜松")).toBeTruthy();
		expect(screen.getByText("显示 2 / 2")).toBeTruthy();
	});

	it("cross-filters top sites when clicking a category row and clears filter", () => {
		const { offlineActor, onlineActor, detail } = makeRichActorsAndDetail();
		mockUseTrafficActors.mockReturnValue({
			data: { range: "24h", actors: [onlineActor, offlineActor] },
			isLoading: false,
			isError: false,
		});
		mockUseTrafficActorDetail.mockReturnValue({
			data: detail,
			isLoading: false,
			isError: false,
		});

		renderWithQueryClient(
			<ActorAnalyticsPanel
				range="24h"
				selectedActor={{ kind: "lan_device", key: "192.168.10.55" }}
				onSelectActor={vi.fn()}
			/>,
		);

		const topSitesHeading = screen.getByText("历史访问网站排行");
		const topSitesCard = topSitesHeading.closest(
			"div.overflow-hidden.rounded-xl",
		) as HTMLElement;
		expect(within(topSitesCard).getByText("GitHub")).toBeTruthy();
		expect(within(topSitesCard).getByText("2 项")).toBeTruthy();

		// Click the "AI" row inside "访问类别占比"
		const catRow = screen.getByRole("button", { name: /AI\s+55\.0%/ });
		fireEvent.click(catRow);

		expect(within(topSitesCard).queryByText("GitHub")).toBeNull();
		expect(within(topSitesCard).getByText("1 项")).toBeTruthy();
		expect(screen.getByText("已筛选: AI")).toBeTruthy();

		// Clicking clear restores all brands
		fireEvent.click(screen.getByRole("button", { name: /已筛选: AI/ }));
		expect(within(topSitesCard).getByText("GitHub")).toBeTruthy();
		expect(within(topSitesCard).getByText("2 项")).toBeTruthy();
	});

	it("expands multi-domain brands and switches between brand and flat domain modes", () => {
		const { offlineActor, onlineActor, detail } = makeRichActorsAndDetail();
		mockUseTrafficActors.mockReturnValue({
			data: { range: "24h", actors: [onlineActor, offlineActor] },
			isLoading: false,
			isError: false,
		});
		mockUseTrafficActorDetail.mockReturnValue({
			data: detail,
			isLoading: false,
			isError: false,
		});

		renderWithQueryClient(
			<ActorAnalyticsPanel
				range="24h"
				selectedActor={{ kind: "lan_device", key: "192.168.10.55" }}
				onSelectActor={vi.fn()}
			/>,
		);

		expect(screen.getByText("2 域名")).toBeTruthy();
		expect(screen.queryByText("api.anthropic.com")).toBeNull();

		// Expand Claude / Anthropic brand group
		const brandButton = screen.getByRole("button", {
			name: /Claude \/ Anthropic.*2 域名/,
		});
		fireEvent.click(brandButton);
		expect(screen.getByText("api.anthropic.com")).toBeTruthy();

		// Collapse again
		fireEvent.click(brandButton);
		expect(screen.queryByText("api.anthropic.com")).toBeNull();

		// Switch to flat domain view
		fireEvent.click(screen.getByRole("button", { name: "原始域名明细" }));
		const table = screen.getByRole("table");
		expect(within(table).getByText("api.anthropic.com")).toBeTruthy();
		expect(within(table).getByText("github.com")).toBeTruthy();
	});

	it("renders spaced 24h heatmap axis ticks and updates live readout on hover and focus", () => {
		const { offlineActor, onlineActor, detail } = makeRichActorsAndDetail();
		mockUseTrafficActors.mockReturnValue({
			data: { range: "24h", actors: [onlineActor, offlineActor] },
			isLoading: false,
			isError: false,
		});
		mockUseTrafficActorDetail.mockReturnValue({
			data: detail,
			isLoading: false,
			isError: false,
		});

		renderWithQueryClient(
			<ActorAnalyticsPanel
				range="24h"
				selectedActor={{ kind: "lan_device", key: "192.168.10.55" }}
				onSelectActor={vi.fn()}
			/>,
		);

		expect(screen.getByText("00:00")).toBeTruthy();
		expect(screen.getByText("12:00")).toBeTruthy();
		expect(screen.getByText("23:00")).toBeTruthy();
		expect(screen.getByText("峰值 14:00 · 140 次")).toBeTruthy();
		expect(screen.getByText("活跃时段 2/24 小时")).toBeTruthy();

		const hour09 = screen.getByRole("button", { name: /^09:00 · 85 次/ });
		fireEvent.mouseEnter(hour09);
		expect(screen.getByText(/09:00–10:00 · 85 次/)).toBeTruthy();

		fireEvent.mouseLeave(hour09);
		expect(screen.getByText("峰值 14:00 · 140 次")).toBeTruthy();

		fireEvent.focus(hour09);
		expect(screen.getByText(/09:00–10:00 · 85 次/)).toBeTruthy();
	});
});
