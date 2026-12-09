import { Code2 } from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import { RuleIcon } from "@/components/rule-icon";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import type { checker } from "@/lib/client.gen";
import { countryToFlag } from "@/lib/countryToFlag";
import { formatBytes, formatSpeed } from "@/lib/format";
import { BUILTIN_PLATFORMS, latencyTone } from "@/lib/nodeFilters";
import { cn } from "@/lib/utils";

type NodeResult = checker.NodeResult;
type PlatformRule = checker.PlatformRule;

const toneText: Record<string, string> = {
	success: "text-success",
	warning: "text-warning",
	danger: "text-danger",
};

function Row({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex items-baseline justify-between gap-3 py-1">
			<span className="shrink-0 text-muted-foreground text-xs">{label}</span>
			<span className="min-w-0 truncate text-right text-foreground text-sm tabular-nums">
				{children}
			</span>
		</div>
	);
}

const PLATFORM_FALLBACK_LABELS: Record<string, string> = {
	netflix: "Netflix",
	youtube: "YouTube",
	youtube_premium: "YouTube Premium",
	openai: "OpenAI / ChatGPT",
	claude: "Anthropic Claude",
	chatgpt_ios: "ChatGPT iOS",
	gemini: "Google Gemini",
	grok: "xAI Grok",
	disney: "Disney+",
	tiktok: "TikTok",
	bilibili_cn: "Bilibili 大陆",
	bilibili_hkmctw: "Bilibili 港澳台",
	bahamut: "巴哈姆特动画疯",
	prime_video: "Prime Video",
	spotify: "Spotify",
};

const PLATFORM_STATUS_LABELS: Record<string, string> = {
	unlocked: "已解锁",
	blocked: "受限",
	originals_only: "仅自制剧",
	web_only: "仅网页端",
	app_only: "仅客户端",
	dns: "DNS 解锁",
	failed: "检测失败",
	timeout: "超时",
	unsupported: "不支持",
};

function formatPlatformStatus(status: string, unlocked: boolean): string {
	if (!status) return unlocked ? "已解锁" : "不支持";
	return PLATFORM_STATUS_LABELS[status.toLowerCase()] ?? status;
}

function platformRows(
	r: NodeResult,
	rules: PlatformRule[],
): Array<{
	key: string;
	label: string;
	icon: string;
	unlocked: boolean;
	status: string;
	region: string;
}> {
	const ruleByKey = Object.fromEntries(rules.map((x) => [x.key, x]));
	const platforms = r.platforms ?? {};
	const seen = new Set<string>();
	const rows = BUILTIN_PLATFORMS.map((key) => {
		seen.add(key);
		const o = platforms[key];
		return {
			key,
			label: ruleByKey[key]?.name ?? PLATFORM_FALLBACK_LABELS[key] ?? key,
			icon: ruleByKey[key]?.icon ?? "",
			unlocked: o?.unlocked === true,
			status: o?.status ?? "",
			region: o?.region ?? "",
		};
	});
	const extra = Object.entries(platforms)
		.filter(([key]) => !seen.has(key))
		.map(([key, o]) => ({
			key,
			label: ruleByKey[key]?.name ?? PLATFORM_FALLBACK_LABELS[key] ?? key,
			icon: ruleByKey[key]?.icon ?? "",
			unlocked: o?.unlocked === true,
			status: o?.status ?? "",
			region: o?.region ?? "",
		}));
	return [...rows, ...extra];
}

function prettyConfig(raw: string): string {
	try {
		return JSON.stringify(JSON.parse(raw), null, 2);
	} catch {
		return raw;
	}
}

export function NodeDetailDialog({
	result,
	rules = [],
	open,
	onOpenChange,
}: {
	result: NodeResult | null;
	rules?: PlatformRule[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-3xl">
				{result ? (
					<>
						<DialogTitle className="truncate pr-6 font-mono">
							{result.node_name}
						</DialogTitle>
						<DialogDescription>
							{result.alive ? "可用" : "不可用"} · {result.node_type || "—"}
						</DialogDescription>

						<div className="mt-4 space-y-4">
							<div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
								<section>
									<p className="mb-1 font-medium text-[11px] text-muted-foreground uppercase tracking-[0.4px]">
										节点信息
									</p>
									<Row label="协议">{result.node_type || "—"}</Row>
									<Row label="服务器">
										<span className="inline-flex items-center gap-1 font-mono">
											{result.server ? `${result.server}:${result.port}` : "—"}
											{result.server ? (
												<CopyButton text={`${result.server}:${result.port}`} />
											) : null}
										</span>
									</Row>
									<Row label="出口 IP">
										<span className="inline-flex items-center gap-1 font-mono">
											{result.ip || "—"}
											{result.ip ? <CopyButton text={result.ip} /> : null}
										</span>
									</Row>
									<Row label="国家 / 地区">{result.country || "—"}</Row>
								</section>

								<section>
									<p className="mb-1 font-medium text-[11px] text-muted-foreground uppercase tracking-[0.4px]">
										性能指标
									</p>
									<Row label="延迟">
										{result.alive ? (
											<span
												className={toneText[latencyTone(result.latency_ms)]}
											>
												{result.latency_ms}ms
											</span>
										) : (
											"—"
										)}
									</Row>
									<Row label="下载速度">
										{result.alive && result.speed_kbps
											? formatSpeed(result.speed_kbps)
											: "—"}
									</Row>
									<Row label="上传速度">
										{result.alive && result.upload_speed_kbps
											? formatSpeed(result.upload_speed_kbps)
											: "—"}
									</Row>
									<Row label="流量消耗">
										{formatBytes(result.traffic_bytes)}
									</Row>
								</section>
							</div>

							<section>
								<p className="mb-1.5 font-medium text-[11px] text-muted-foreground uppercase tracking-[0.4px]">
									平台解锁详情
								</p>
								<div className="grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-2">
									{platformRows(result, rules).map((p) => (
										<div
											key={p.key}
											className="flex items-center justify-between gap-2 text-xs"
										>
											<span className="flex min-w-0 items-center gap-1.5 text-foreground">
												<RuleIcon icon={p.icon} label={p.label} size={14} />
												<span className="truncate">{p.label}</span>
											</span>
											<span className="flex shrink-0 items-center gap-1.5">
												{p.region ? (
													<span className="text-muted-foreground">
														{countryToFlag(p.region)} {p.region}
													</span>
												) : null}
												<span
													className={cn(
														"inline-flex items-center rounded-full border px-2 py-0.5",
														p.unlocked
															? "border-success-line bg-success-muted text-success"
															: "border-border text-muted-foreground",
													)}
												>
													{formatPlatformStatus(p.status, p.unlocked)}
												</span>
											</span>
										</div>
									))}
								</div>
							</section>

							<section>
								<Disclosure
									icon={<Code2 className="size-3.5" />}
									title="原始节点配置"
									summary="点击展开查看与复制 JSON"
								>
									<div className="flex items-start gap-2">
										<pre className="min-w-0 flex-1 overflow-x-auto rounded-md bg-secondary p-2 font-mono text-[11px] text-foreground">
											{prettyConfig(result.config || "")}
										</pre>
										<CopyButton text={result.config || ""} />
									</div>
								</Disclosure>
							</section>
						</div>
					</>
				) : null}
			</DialogContent>
		</Dialog>
	);
}
