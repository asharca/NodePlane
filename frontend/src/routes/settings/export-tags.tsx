import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { RequestError } from "@/components/request-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { UnsavedChangesBar } from "@/components/ui/unsaved-bar";
import { isApiError } from "@/lib/client";
import type { settings } from "@/lib/client.gen";
import { toast } from "@/lib/toast";
import { useRules, useSettings, useUpdateSettings } from "@/queries";

export const Route = createFileRoute("/settings/export-tags")({
	component: ExportTagsPage,
});

type PlatformTag = settings.PlatformTag;

function ExportTagsPage() {
	const settingsQuery = useSettings();
	const rulesQuery = useRules();
	const updateMut = useUpdateSettings();

	const [showCountry, setShowCountry] = useState(false);
	const [showSpeed, setShowSpeed] = useState(true);
	const [tags, setTags] = useState<Record<string, PlatformTag>>({});

	const loaded = settingsQuery.data;
	const rules = rulesQuery.data?.rules ?? [];

	useEffect(() => {
		if (!loaded) return;
		const cfg = loaded.export_tags;
		setShowCountry(cfg?.show_country ?? false);
		setShowSpeed(cfg?.show_speed ?? true);
		const byKey: Record<string, PlatformTag> = {};
		for (const p of cfg?.platforms ?? []) byKey[p.key] = { ...p };
		for (const r of rules) {
			if (!byKey[r.key]) {
				byKey[r.key] = { key: r.key, label: r.name || r.key, enabled: true };
			}
		}
		setTags(byKey);
	}, [loaded, rules]);

	// Every rule is taggable, in rule order. youtube_premium folds into YouTube's
	// "YT+" modifier at export time, so it has no standalone tag row.
	const tagKeys: string[] = rules
		.map((r) => r.key)
		.filter((k) => k !== "youtube_premium");

	const setTag = (key: string, patch: Partial<PlatformTag>) =>
		setTags((prev) => ({
			...prev,
			[key]: { ...{ key, label: "", enabled: true }, ...prev[key], ...patch },
		}));

	const labelFor = (key: string) =>
		rules.find((r) => r.key === key)?.name ?? key;

	function buildPreview(): string {
		const parts = ["HK-01"];
		if (showCountry) parts.push("HK");
		for (const k of tagKeys.filter((k) => tags[k]?.enabled).slice(0, 3)) {
			parts.push(tags[k]?.label || labelFor(k));
		}
		if (showSpeed) parts.push("10.5MB");
		return parts.join("|");
	}

	function save() {
		if (!loaded) return;
		const platforms: PlatformTag[] = tagKeys
			.map((k) => tags[k])
			.filter(Boolean);
		const next: settings.UserSettings = {
			...loaded,
			export_tags: {
				show_country: showCountry,
				show_speed: showSpeed,
				platforms,
			},
		};
		updateMut.mutate(next, {
			onSuccess: () => toast.success("导出标签设置已保存"),
			onError: (e) => toast.error(isApiError(e) ? e.message : "保存失败"),
		});
	}

	const resetToLoaded = () => {
		if (!loaded) return;
		const cfg = loaded.export_tags;
		setShowCountry(cfg?.show_country ?? false);
		setShowSpeed(cfg?.show_speed ?? true);
		const byKey: Record<string, PlatformTag> = {};
		for (const p of cfg?.platforms ?? []) byKey[p.key] = { ...p };
		for (const r of rules) {
			if (!byKey[r.key]) {
				byKey[r.key] = { key: r.key, label: r.name || r.key, enabled: true };
			}
		}
		setTags(byKey);
	};

	const isDirty = useMemo(() => {
		if (!loaded) return false;
		const cfg = loaded.export_tags;
		if (showCountry !== (cfg?.show_country ?? false)) return true;
		if (showSpeed !== (cfg?.show_speed ?? true)) return true;
		const savedByKey = new Map(
			(cfg?.platforms ?? []).map((p) => [p.key, p] as const),
		);
		for (const k of tagKeys) {
			const cur = tags[k];
			if (!cur) continue;
			const saved = savedByKey.get(k);
			const defaultLabel = rules.find((r) => r.key === k)?.name || k;
			const savedEnabled = saved?.enabled ?? true;
			const savedLabel = saved?.label ?? defaultLabel;
			if (cur.enabled !== savedEnabled || cur.label !== savedLabel) return true;
		}
		return false;
	}, [loaded, showCountry, showSpeed, tagKeys, tags, rules]);

	if (settingsQuery.isLoading) {
		return <Skeleton className="h-64 w-full rounded-xl" />;
	}

	if (settingsQuery.isError && !loaded) {
		return (
			<RequestError
				compact
				title="导出标签设置加载失败"
				onRetry={() => void settingsQuery.refetch()}
				retrying={settingsQuery.isFetching}
			/>
		);
	}

	return (
		<div className="space-y-4">
			<p className="text-muted-foreground text-xs">
				导出订阅时附加到节点名称末尾的标签，预览效果：{" "}
				<code className="rounded bg-secondary px-1 font-mono">
					{buildPreview()}
				</code>
			</p>

			<section className="space-y-3 rounded-xl border border-border bg-card/60 p-4 md:p-5">
				<div className="flex items-center justify-between gap-3 text-sm">
					<span>显示识别地区</span>
					<Switch
						aria-label="显示识别地区"
						checked={showCountry}
						onCheckedChange={(v) => setShowCountry(v === true)}
					/>
				</div>
				<div className="flex items-center justify-between gap-3 text-sm">
					<span>显示测速结果</span>
					<Switch
						aria-label="显示测速结果"
						checked={showSpeed}
						onCheckedChange={(v) => setShowSpeed(v === true)}
					/>
				</div>
			</section>

			<section className="rounded-xl border border-border bg-card/60 p-4 md:p-5">
				<p className="mb-3 font-medium text-foreground text-sm">平台解锁标签</p>
				<div className="space-y-2.5">
					{tagKeys.map((key) => {
						const t = tags[key];
						return (
							<div
								key={key}
								className="flex flex-wrap items-center justify-between gap-3"
							>
								<Label
									htmlFor={`export-tag-${key}`}
									className="w-32 shrink-0 truncate text-xs"
								>
									{labelFor(key)}
								</Label>
								<div className="flex items-center gap-3">
									<Input
										id={`export-tag-${key}`}
										value={t?.label ?? ""}
										placeholder={key}
										onChange={(e) => setTag(key, { label: e.target.value })}
										className="h-8 w-36 text-xs"
									/>
									<Switch
										aria-label={`导出时包含 ${labelFor(key)} 标签`}
										checked={t?.enabled ?? true}
										onCheckedChange={(v) =>
											setTag(key, { enabled: v === true })
										}
									/>
								</div>
							</div>
						);
					})}
				</div>
			</section>

			<UnsavedChangesBar
				dirty={isDirty}
				saving={updateMut.isPending}
				saveLabel="保存导出标签"
				onReset={resetToLoaded}
				onSave={save}
			/>

			{!isDirty && (
				<div className="flex justify-end">
					<Button
						variant="default"
						loading={updateMut.isPending}
						disabled={!isDirty}
						onClick={save}
					>
						保存导出标签
					</Button>
				</div>
			)}
		</div>
	);
}
