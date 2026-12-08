import { defineEventHandler, getHeader, proxyRequest, readRawBody } from "h3";

export default defineEventHandler(async (event) => {
	const base = process.env.ENCORE_URL ?? "http://localhost:4000";
	const target =
		base + (event.url.pathname + event.url.search).replace(/^\/api/, "");
	const hasBody = ["POST", "PUT", "PATCH", "DELETE"].includes(event.req.method);
	const body = hasBody ? await readRawBody(event) : undefined;

	const forwardedHost = getHeader(event, "x-forwarded-host") || getHeader(event, "host") || event.url.host;
	const forwardedProto =
		getHeader(event, "x-forwarded-proto") ||
		event.url.protocol.replace(/:$/, "") ||
		"http";

	const headers: Record<string, string> = {};
	if (forwardedHost) headers["x-forwarded-host"] = forwardedHost;
	if (forwardedProto) headers["x-forwarded-proto"] = forwardedProto;

	return proxyRequest(event, target, {
		headers,
		fetchOptions: {
			redirect: "manual",
			...(body !== undefined ? { body } : {}),
		},
	});
});
