import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { defineEventHandler } from "h3";

let cachedNotFoundHtml: string | null = null;

const FALLBACK_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>页面未找到 · NodePlane 文档</title></head><body style="font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;text-align:center"><div><p>404</p><h1>页面未找到</h1><p>您访问的文档页面可能已被移动、删除或链接拼写有误。</p><p><a href="/docs/">返回文档首页</a></p></div></body></html>`;

async function loadDocsNotFoundHtml(): Promise<string> {
	if (cachedNotFoundHtml !== null) return cachedNotFoundHtml;
	const candidates = [
		resolve(process.cwd(), ".output/public/docs/404.html"),
		resolve(process.cwd(), "public/docs/404.html"),
	];
	for (const filePath of candidates) {
		try {
			const html = await readFile(filePath, "utf-8");
			cachedNotFoundHtml = html;
			return html;
		} catch {
			// Try next candidate
		}
	}
	return FALLBACK_HTML;
}

export default defineEventHandler(async () => {
	const html = await loadDocsNotFoundHtml();
	return new Response(html, {
		status: 404,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
		},
	});
});
