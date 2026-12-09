import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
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
					{ source: "mihomo", label: "Mihomo 网关", available: true, detail: "1 活跃连接" },
				],
				updated_at: "2026-12-09T05:30:00Z",
			},
			isLoading: false,
		});

		renderWithQueryClient(<LiveActivityPanel />);

		expect(screen.getByText("实时动态 · 正在访问")).toBeTruthy();
		expect(screen.getByText("Mihomo 网关")).toBeTruthy();
	});
});
