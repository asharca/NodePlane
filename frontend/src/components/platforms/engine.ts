import { useMonaco } from "@monaco-editor/react";
import { useEffect } from "react";

export const RULE_TYPES = ["condition", "js", "ts", "tengo", "lua"] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export const RULE_TYPE_LABELS: Record<RuleType, string> = {
	condition: "条件规则",
	js: "JavaScript",
	ts: "TypeScript",
	tengo: "Tengo",
	lua: "Lua",
};

export const MONACO_LANG: Record<RuleType, string> = {
	condition: "plaintext",
	js: "javascript",
	ts: "typescript",
	tengo: "go",
	lua: "lua",
};

export const TYPE_COLORS: Record<RuleType, string> = {
	condition: "bg-blue-500/10 text-blue-400 border-blue-500/30",
	js: "bg-yellow-500/10 text-yellow-400 border-yellow-500/30",
	ts: "bg-blue-600/10 text-blue-300 border-blue-600/30",
	tengo: "bg-cyan-500/10 text-cyan-400 border-cyan-500/30",
	lua: "bg-purple-500/10 text-purple-400 border-purple-500/30",
};

const emptyCondition = {
	url: "",
	method: "GET",
	status_code: 0,
	body_contains: [] as string[],
	body_contains_any: [] as string[],
	body_not_contains: [] as string[],
	final_url_contains: "",
	final_url_not_contains: "",
};

const emptyScript = { prelude: "", code: "" };

export function defaultDef(type: RuleType) {
	return type === "condition" ? { ...emptyCondition } : { ...emptyScript };
}

export const ENGINE_DOCS: Record<
	RuleType,
	{ sections: { h: string; body: string }[] }
> = {
	condition: {
		sections: [
			{
				h: "字段说明",
				body: `url                    string   必填，请求目标 URL
method                 string   GET | HEAD | POST
status_code            int      0 = 任意状态码
body_contains          []string 响应体必须全部包含
body_contains_any      []string 响应体满足其一即可
body_not_contains      []string 响应体不能包含
final_url_contains     string   重定向后 URL 必须包含
final_url_not_contains string   重定向后 URL 不能包含`,
			},
		],
	},
	js: {
		sections: [
			{
				h: "http_get(url, opts?)",
				body: `const r = http_get("https://example.com", {
  headers: { "Accept": "application/json" }
})
r.status     // 状态码 (number)
r.body       // 响应体 (string)
r.final_url  // 重定向后的最终 URL (string)`,
			},
			{
				h: "可用全局对象",
				body: `JSON · Math · parseInt · parseFloat
encodeURIComponent · Array · RegExp · Date`,
			},
			{
				h: "返回值要求",
				body: `// 末行表达式或显式 return 布尔值：
return r.status === 200 && r.body.includes("OK")`,
			},
			{
				h: "不支持特性",
				body: "import / require · fetch · async/await · Node.js API",
			},
		],
	},
	ts: {
		sections: [
			{
				h: "http_get 类型声明",
				body: `declare function http_get(
  url: string,
  opts?: { headers?: Record<string, string> }
): { status: number; body: string; final_url: string };`,
			},
			{
				h: "支持语法",
				body: `types · interfaces · generics · enums
箭头函数 · 可选链 (?.) · 空值合并 (??)
const / let · 解构 · 展开运算符`,
			},
			{
				h: "返回值要求",
				body: `return r.status === 200 && r.body.includes("OK")`,
			},
			{
				h: "不支持特性",
				body: "import / export · npm 包 · async/await",
			},
		],
	},
	tengo: {
		sections: [
			{
				h: "http_get 调用示例",
				body: `r := http_get("https://example.com")
r.status     // 状态码 (int)
r.body       // 响应体 (string)
r.final_url  // 最终 URL (string)
r.error      // 错误信息（成功时为空字符串）`,
			},
			{
				h: '标准库 — import("name")',
				body: `"fmt"    fmt.sprintf, fmt.println
"text"   text.contains, text.has_prefix, text.split …
"json"   json.encode, json.decode
"math"   math.abs, math.floor, math.sqrt
"base64" base64.encode, base64.decode
"times"  times.now, times.format`,
			},
			{
				h: "结果输出",
				body: `// 将布尔结果赋值给预声明变量 output：
output = r.status == 200`,
			},
		],
	},
	lua: {
		sections: [
			{
				h: "http_get(url, opts?)",
				body: `local r = http_get("https://example.com", {
  headers = { ["User-Agent"] = "bot" }
})
-- r.status / r.body / r.final_url / r.error`,
			},
			{
				h: "可用标准库",
				body: `string  string.find, string.match, string.gsub …
table   table.insert, table.concat …
math    math.abs, math.floor, math.random …
os      os.time, os.date`,
			},
			{
				h: "返回值要求",
				body: `return r.status == 200 and
       r.body:find("currentMember") ~= nil`,
			},
		],
	},
};

const MONACO_DTS = `declare function http_get(
  url: string,
  opts?: { headers?: Record<string, string> }
): { readonly status: number; readonly body: string; readonly final_url: string };
`;

export function useMonacoSetup() {
	const monaco = useMonaco();
	useEffect(() => {
		if (!monaco) return;
		monaco.typescript.javascriptDefaults.addExtraLib(
			MONACO_DTS,
			"subs-check.d.ts",
		);
		monaco.typescript.typescriptDefaults.addExtraLib(
			MONACO_DTS,
			"subs-check.d.ts",
		);
		monaco.typescript.javascriptDefaults.setCompilerOptions({
			target: monaco.typescript.ScriptTarget.ES2015,
			allowNonTsExtensions: true,
		});
		monaco.typescript.typescriptDefaults.setCompilerOptions({
			target: monaco.typescript.ScriptTarget.ES2015,
			strict: false,
			allowNonTsExtensions: true,
		});
	}, [monaco]);
}
