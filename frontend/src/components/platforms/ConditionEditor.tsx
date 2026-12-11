import { FormField as FL } from "@/components/form-field";

export function ConditionEditor({
	def,
	onChange,
}: {
	def: Record<string, unknown>;
	onChange: (d: Record<string, unknown>) => void;
}) {
	const set = (k: string, v: unknown) => onChange({ ...def, [k]: v });
	const listVal = (v: unknown) =>
		Array.isArray(v) ? (v as string[]).join(", ") : "";
	const parseList = (s: string) =>
		s
			.split(",")
			.map((x) => x.trim())
			.filter(Boolean);
	const inp =
		"h-8 w-full rounded-lg border border-border-strong/75 bg-background px-2.5 text-sm outline-none transition-colors hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-ring/25";

	return (
		<div className="max-w-lg space-y-3">
			<FL label="请求 URL（必填）">
				<input
					value={(def?.url as string) ?? ""}
					onChange={(e) => set("url", e.target.value)}
					placeholder="https://example.com/api"
					className={inp}
				/>
			</FL>
			<div className="grid grid-cols-2 gap-3">
				<FL label="请求方法">
					<select
						value={(def?.method as string) ?? "GET"}
						onChange={(e) => set("method", e.target.value)}
						className={inp}
					>
						{["GET", "HEAD", "POST"].map((m) => (
							<option key={m}>{m}</option>
						))}
					</select>
				</FL>
				<FL label="期望状态码（0 表示任意）">
					<input
						type="number"
						value={(def?.status_code as number) ?? 0}
						onChange={(e) => set("status_code", Number(e.target.value))}
						className={inp}
					/>
				</FL>
			</div>
			<FL label="响应体必须包含全部关键词（逗号分隔）">
				<input
					value={listVal(def?.body_contains)}
					onChange={(e) => set("body_contains", parseList(e.target.value))}
					placeholder="keyword1, keyword2"
					className={inp}
				/>
			</FL>
			<FL label="响应体包含任一关键词">
				<input
					value={listVal(def?.body_contains_any)}
					onChange={(e) => set("body_contains_any", parseList(e.target.value))}
					placeholder="alt1, alt2"
					className={inp}
				/>
			</FL>
			<FL label="响应体不得包含关键词">
				<input
					value={listVal(def?.body_not_contains)}
					onChange={(e) => set("body_not_contains", parseList(e.target.value))}
					placeholder="blocked, unavailable"
					className={inp}
				/>
			</FL>
			<FL label="最终跳转 URL 必须包含">
				<input
					value={(def?.final_url_contains as string) ?? ""}
					onChange={(e) => set("final_url_contains", e.target.value)}
					className={inp}
				/>
			</FL>
			<FL label="最终跳转 URL 不得包含">
				<input
					value={(def?.final_url_not_contains as string) ?? ""}
					onChange={(e) => set("final_url_not_contains", e.target.value)}
					className={inp}
				/>
			</FL>
		</div>
	);
}
