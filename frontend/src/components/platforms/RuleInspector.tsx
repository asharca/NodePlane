import { useQueryClient } from "@tanstack/react-query";
import {
	BookOpen,
	ChevronLeft,
	Loader2,
	Play,
	RotateCcw,
	Trash2,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { IconPickerPopover } from "@/components/platforms/IconPickerPopover";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { client } from "@/lib/client";
import type { checker } from "@/lib/client.gen";
import { useTheme } from "@/lib/theme";
import { toast } from "@/lib/toast";
import { scheduleUndoableAction } from "@/lib/undo";
import { cn } from "@/lib/utils";
import {
	queryKeys,
	useCreateRule,
	useDeleteRule,
	useResetRule,
	useTestNodes,
	useUpdateRule,
} from "@/queries";
import { ConditionEditor } from "./ConditionEditor";
import { ConsolePanel } from "./ConsolePanel";
import { DocsPanel } from "./DocsPanel";
import {
	defaultDef,
	RULE_TYPE_LABELS,
	RULE_TYPES,
	type RuleType,
} from "./engine";
import { ScriptEditorArea } from "./ScriptEditorArea";

type PlatformRule = checker.PlatformRule;
type TestRuleResult = checker.TestRuleResult;

// The script languages (js/ts/tengo/lua) all share the { prelude, code } def
// shape; only "condition" has a different shape. Switching within a shape keeps
// the def; switching across shapes stashes it so it can be restored on return.
type DefShape = "condition" | "script";
const shapeOf = (t: RuleType): DefShape =>
	t === "condition" ? "condition" : "script";

export function RuleInspector({
	rule,
	onClose,
	onSaved,
	onMobileBack,
}: {
	// rule === undefined => draft (create); else edit
	rule?: PlatformRule;
	onClose: () => void;
	onSaved: (ruleId: string) => void;
	onMobileBack?: () => void;
}) {
	const isEdit = !!rule;
	const qc = useQueryClient();
	const { theme } = useTheme();
	const monacoTheme = theme === "dark" ? "vs-dark" : "vs";

	const [name, setName] = useState(rule?.name ?? "");
	const [ruleKey, setRuleKey] = useState(rule?.key ?? "");
	const [icon, setIcon] = useState(rule?.icon ?? "");
	const [enabled, setEnabled] = useState(rule?.enabled ?? true);
	const initialRuleType: RuleType = RULE_TYPES.includes(
		rule?.rule_type as RuleType,
	)
		? (rule?.rule_type as RuleType)
		: "condition";
	const [ruleType, setRuleType] = useState<RuleType>(
		rule ? initialRuleType : "js",
	);
	const [def, setDef] = useState<Record<string, unknown>>(
		(rule?.definition as Record<string, unknown>) ?? defaultDef("js"),
	);
	// Remembers the def for the shape not currently being edited, so toggling
	// between a script language and condition (and back) doesn't lose work.
	const [defStash, setDefStash] = useState<
		Partial<Record<DefShape, Record<string, unknown>>>
	>({});
	const [activeTab, setActiveTab] = useState<"prelude" | "code">("code");
	const [testResult, setTestResult] = useState<TestRuleResult | null>(null);
	const [testing, setTesting] = useState(false);
	const [testNodeId, setTestNodeId] = useState("");
	const [showDocs, setShowDocs] = useState(true);
	const consoleRef = useRef<HTMLDivElement>(null);

	const testNodes = useTestNodes().data?.nodes ?? [];
	const createMut = useCreateRule();
	const updateMut = useUpdateRule();
	const deleteMut = useDeleteRule();
	const resetMut = useResetRule();
	const saving = createMut.isPending || updateMut.isPending;

	function changeType(t: RuleType) {
		if (t === ruleType) return;
		const from = shapeOf(ruleType);
		const to = shapeOf(t);
		if (from !== to) {
			// Crossing def shapes: stash the current def under its shape and
			// restore the target shape's stashed def (or a blank one).
			setDefStash((prev) => ({ ...prev, [from]: def }));
			setDef(defStash[to] ?? defaultDef(t));
		}
		// Same shape (script→script): keep the def; only the interpreter changes.
		setRuleType(t);
		setTestResult(null);
	}

	async function runTest() {
		setTesting(true);
		setTestResult(null);
		try {
			const res = await client.checker.TestRule({
				rule_type: ruleType,
				definition: def as never,
				node_id: testNodeId || "",
			});
			setTestResult(res);
			setTimeout(
				() => consoleRef.current?.scrollIntoView({ behavior: "smooth" }),
				80,
			);
		} catch {
			setTestResult({
				ok: false,
				error: "请求失败",
				duration_ms: 0,
				status_code: 0,
				final_url: "",
				body: "",
				response_headers: {},
				node_name: "",
				trace: { platform: "", result: false, steps: [] },
			});
		} finally {
			setTesting(false);
		}
	}

	function save() {
		if (isEdit && rule) {
			updateMut.mutate(
				{
					id: rule.id,
					params: {
						name,
						icon,
						enabled,
						rule_type: ruleType,
						definition: def as never,
						sort_order: rule.sort_order,
					},
				},
				{
					// Stay on the rule after saving instead of closing the inspector.
					onSuccess: () => {
						toast.success("规则已保存");
						onSaved(rule.id);
					},
					onError: () => toast.error("保存失败"),
				},
			);
		} else {
			createMut.mutate(
				{
					name,
					key: ruleKey,
					icon,
					enabled,
					rule_type: ruleType,
					definition: def as never,
					sort_order: 1000,
				},
				{
					// Switch from draft to editing the freshly created rule.
					onSuccess: (created) => {
						toast.success("规则已创建");
						onSaved(created.id);
					},
					onError: () => toast.error("创建失败"),
				},
			);
		}
	}

	// Undo over confirmation: eliminate native window.confirm() and use 5.5s undoable delete
	function remove() {
		if (!rule) return;
		const target = rule;
		const prevRules = qc.getQueryData<checker.ListRulesResponse>(
			queryKeys.platformRules(),
		);
		scheduleUndoableAction({
			title: `已删除规则“${target.name}”`,
			description: "5 秒内可点击撤销恢复该平台检测规则",
			undoneTitle: `已恢复规则“${target.name}”`,
			errorTitle: "删除规则失败，已恢复",
			durationMs: 5500,
			onOptimistic: () => {
				if (prevRules) {
					qc.setQueryData<checker.ListRulesResponse>(
						queryKeys.platformRules(),
						{
							...prevRules,
							rules: prevRules.rules.filter((r) => r.id !== target.id),
						},
					);
				}
				onClose();
			},
			onUndo: () => {
				if (prevRules) {
					qc.setQueryData(queryKeys.platformRules(), prevRules);
				}
				onSaved(target.id);
			},
			onCommit: () => deleteMut.mutateAsync(target.id),
		});
	}

	const isDirty = useMemo(() => {
		if (!rule) return Boolean(name.trim() || ruleKey.trim());
		return (
			name !== (rule.name ?? "") ||
			icon !== (rule.icon ?? "") ||
			enabled !== (rule.enabled ?? true) ||
			ruleType !== (rule.rule_type as RuleType) ||
			JSON.stringify(def) !== JSON.stringify(rule.definition ?? {})
		);
	}, [rule, name, ruleKey, icon, enabled, ruleType, def]);

	function resetLocalEdits() {
		if (!rule) return;
		setName(rule.name ?? "");
		setIcon(rule.icon ?? "");
		setEnabled(rule.enabled ?? true);
		setRuleType((rule.rule_type as RuleType) ?? "js");
		setDef((rule.definition as Record<string, unknown>) ?? defaultDef("js"));
		setDefStash({});
	}

	const canSave = name.trim() && (isEdit || ruleKey.trim());

	return (
		<div className="flex h-full min-w-0 flex-1 flex-col">
			{/* identity header */}
			<div className="flex flex-wrap items-center gap-3 border-border border-b px-4 py-3">
				{onMobileBack && (
					<button
						type="button"
						onClick={onMobileBack}
						className="-ml-1 rounded p-1 text-muted-foreground hover:text-foreground lg:hidden"
						aria-label="返回列表"
					>
						<ChevronLeft size={18} />
					</button>
				)}
				<IconPickerPopover
					value={icon}
					onChange={setIcon}
					name={name}
					size={40}
				/>
				<div className="min-w-0 flex-1">
					<input
						value={name}
						onChange={(e) => setName(e.target.value)}
						placeholder="规则名称"
						className="w-full bg-transparent font-semibold text-base focus:outline-none"
					/>
					<div className="mt-0.5">
						{isEdit ? (
							<span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
								{rule?.key}
							</span>
						) : (
							<input
								value={ruleKey}
								onChange={(e) =>
									setRuleKey(e.target.value.toLowerCase().replace(/\s+/g, "_"))
								}
								placeholder="规则标识（英文 key）"
								className="h-7 w-36 rounded-md border border-border-strong/75 bg-background px-2 font-mono text-[11px] outline-none transition-colors hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-ring/25"
							/>
						)}
					</div>
				</div>
				<div className="flex w-full items-center gap-2.5 lg:ml-auto lg:w-auto">
					<div className="flex min-w-0 flex-1 overflow-x-auto rounded-lg border border-border bg-background p-0.5 lg:flex-none">
						{RULE_TYPES.map((t) => (
							<button
								key={t}
								type="button"
								onClick={() => changeType(t)}
								className={cn(
									"shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-[11px] transition-colors",
									ruleType === t
										? "bg-secondary text-foreground"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{RULE_TYPE_LABELS[t]}
							</button>
						))}
					</div>
					<button
						type="button"
						onClick={() => setShowDocs((d) => !d)}
						className={cn(
							"hidden h-7 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors lg:flex",
							showDocs
								? "border-primary/40 text-primary"
								: "border-border text-muted-foreground hover:bg-secondary",
						)}
						aria-pressed={showDocs}
					>
						<BookOpen size={12} /> 文档
					</button>
					<Switch
						checked={enabled}
						onCheckedChange={(v) => setEnabled(v === true)}
					/>
					{isEdit && (
						<button
							type="button"
							onClick={remove}
							className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-danger"
							aria-label="删除规则"
						>
							<Trash2 size={15} />
						</button>
					)}
				</div>
			</div>

			{/* editor + test (left) · docs (right) */}
			<div className="flex min-h-0 flex-1 overflow-hidden">
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
					{/* definition */}
					<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
						{ruleType === "condition" ? (
							<div className="flex-1 overflow-y-auto p-4">
								<ConditionEditor def={def} onChange={setDef} />
							</div>
						) : (
							<ScriptEditorArea
								def={def}
								onChange={setDef}
								lang={ruleType}
								monacoTheme={monacoTheme}
								activeTab={activeTab}
								onTabChange={setActiveTab}
							/>
						)}
					</div>

					{/* test */}
					<div className="border-border border-t bg-card/40">
						<div className="flex items-center gap-2 px-4 py-2.5">
							<select
								value={testNodeId}
								onChange={(e) => setTestNodeId(e.target.value)}
								className="h-8 max-w-[180px] rounded-lg border border-border-strong/75 bg-background px-2.5 text-foreground text-xs outline-none transition-colors hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-ring/25"
								title="选择测试所走节点"
							>
								<option value="">直连（不使用代理）</option>
								{testNodes.map((n) => (
									<option key={n.id} value={n.id}>
										{n.name}
									</option>
								))}
							</select>
							<button
								type="button"
								onClick={runTest}
								disabled={testing}
								className="flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 font-medium text-primary-foreground text-xs transition-colors hover:bg-primary/90 disabled:opacity-50"
							>
								{testing ? (
									<Loader2 size={11} className="animate-spin" />
								) : (
									<Play size={11} />
								)}
								{testing ? "测试中…" : "运行测试"}
							</button>
						</div>
						<div ref={consoleRef}>
							{(testResult || testing) && (
								<ConsolePanel
									result={testResult}
									loading={testing}
									nodeLabel={
										testResult?.node_name ??
										(testNodeId
											? (testNodes.find((n) => n.id === testNodeId)?.name ?? "")
											: "")
									}
								/>
							)}
						</div>
					</div>
				</div>
				{showDocs && (
					<div className="hidden w-80 shrink-0 overflow-y-auto border-border border-l lg:block">
						<DocsPanel ruleType={ruleType} />
					</div>
				)}
			</div>

			{/* footer */}
			<div className="flex flex-wrap items-center gap-2 border-border border-t px-4 py-3">
				{isEdit && rule?.is_default && rule.customized && (
					<>
						<span className="rounded bg-warning-muted px-1.5 py-0.5 text-[11px] text-warning">
							已自定义
						</span>
						<button
							type="button"
							onClick={() =>
								resetMut.mutate(rule.id, {
									onSuccess: () => {
										toast.success("已恢复默认规则");
										onClose();
									},
									onError: () => toast.error("恢复默认失败"),
								})
							}
							disabled={resetMut.isPending}
							className="rounded-md border border-border px-2.5 py-1 text-muted-foreground text-xs hover:bg-secondary disabled:opacity-50"
						>
							恢复默认
						</button>
					</>
				)}
				{isDirty ? (
					<span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
						<span
							aria-hidden="true"
							className="size-1.5 rounded-full bg-warning"
						/>
						有未保存更改
					</span>
				) : null}
				<div className="ml-auto flex items-center gap-2">
					{isEdit && isDirty ? (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={saving}
							onClick={resetLocalEdits}
						>
							<RotateCcw className="size-3.5" />
							还原
						</Button>
					) : null}
					<Button
						variant="default"
						size="sm"
						onClick={save}
						disabled={saving || !canSave || (isEdit && !isDirty)}
					>
						{saving && <Loader2 size={11} className="animate-spin" />}
						{isEdit ? "保存修改" : "创建规则"}
					</Button>
				</div>
			</div>
		</div>
	);
}
