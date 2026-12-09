import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client, isApiError } from "../lib/client";
import type { checker } from "../lib/client.gen";
import { queryKeys } from "./queryKeys";

const DEFAULT_PAGE_SIZE = 20;

export function useSchedulerHistory(
	subscriptionId: string,
	opts: { enabled?: boolean; Limit?: number } = {},
) {
	return useQuery({
		queryKey: queryKeys.schedulerHistory(subscriptionId),
		queryFn: () =>
			client.checker.ListJobs(subscriptionId, {
				Limit: opts.Limit ?? 8,
				Offset: 0,
			}),
		enabled: (opts.enabled ?? true) && !!subscriptionId,
		staleTime: 15_000,
	});
}

export function useLatestJobs() {
	return useQuery({
		queryKey: queryKeys.latestJobs(),
		queryFn: () => client.checker.LatestJobs(),
		staleTime: 15_000,
	});
}

export function useJobs(
	subscriptionId: string,
	opts: { Limit?: number; Offset?: number } = {},
) {
	return useQuery({
		queryKey: queryKeys.jobs(subscriptionId),
		queryFn: () =>
			client.checker.ListJobs(subscriptionId, {
				Limit: opts.Limit ?? DEFAULT_PAGE_SIZE,
				Offset: opts.Offset ?? 0,
			}),
		enabled: !!subscriptionId,
	});
}

export function useResults(subscriptionId: string, jobId: string | null) {
	return useQuery({
		queryKey: queryKeys.results(subscriptionId, jobId),
		queryFn: () =>
			client.checker.GetResults(subscriptionId, { JobID: jobId ?? "" }),
		enabled: !!subscriptionId,
		retry: (failureCount, err) => {
			// 404 = no completed checks yet; don't hammer.
			if (isApiError(err) && err.status === 404) return false;
			return failureCount < 2;
		},
	});
}

export function useExportLogs(
	subscriptionId: string,
	options: { enabled?: boolean } = {},
) {
	return useQuery({
		queryKey: queryKeys.exportLogs(subscriptionId),
		queryFn: () => client.checker.GetExportLogs(subscriptionId),
		enabled: (options.enabled ?? true) && !!subscriptionId,
		staleTime: 30_000,
	});
}

export function useTriggerCheck() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (args: {
			subscriptionId: string;
			params?: Partial<checker.TriggerParams>;
		}) =>
			client.checker.TriggerCheck(args.subscriptionId, {
				speed_test: false,
				upload_speed_test: false,
				media_apps: [],
				debug: false,
				node_ids: [],
				...args.params,
			}),
		onSuccess: (_data, vars) => {
			qc.invalidateQueries({ queryKey: queryKeys.jobs(vars.subscriptionId) });
			qc.invalidateQueries({ queryKey: queryKeys.latestJobs() });
			qc.invalidateQueries({ queryKey: queryKeys.nodes(vars.subscriptionId) });
		},
	});
}

export function useCancelCheck(subscriptionId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (jobId: string) => client.checker.CancelCheck(jobId),
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.jobs(subscriptionId) });
			qc.invalidateQueries({ queryKey: queryKeys.latestJobs() });
		},
	});
}

export function useSetNodeEnabled(subscriptionId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (args: { nodeId: string; enabled: boolean }) =>
			client.checker.SetNodeEnabled(args.nodeId, { enabled: args.enabled }),
		onMutate: async (args) => {
			const nodesKey = queryKeys.nodes(subscriptionId);
			const resultsPrefix = ["results", subscriptionId] as const;
			await Promise.all([
				qc.cancelQueries({ queryKey: nodesKey }),
				qc.cancelQueries({ queryKey: resultsPrefix }),
			]);
			const prevNodes = qc.getQueryData<checker.ListNodesResponse>(nodesKey);
			const prevResults = qc.getQueriesData<checker.ResultsResponse>({
				queryKey: resultsPrefix,
			});

			if (prevNodes) {
				qc.setQueryData<checker.ListNodesResponse>(nodesKey, {
					...prevNodes,
					nodes: prevNodes.nodes.map((n) =>
						n.node_id === args.nodeId ? { ...n, enabled: args.enabled } : n,
					),
				});
			}

			for (const [key, data] of prevResults) {
				if (!data) continue;
				qc.setQueryData<checker.ResultsResponse>(key, {
					...data,
					results: data.results.map((r) =>
						r.node_id === args.nodeId ? { ...r, enabled: args.enabled } : r,
					),
				});
			}

			return { prevNodes, prevResults };
		},
		onError: (_err, _args, ctx) => {
			if (ctx?.prevNodes) {
				qc.setQueryData(queryKeys.nodes(subscriptionId), ctx.prevNodes);
			}
			if (ctx?.prevResults) {
				for (const [key, data] of ctx.prevResults) {
					qc.setQueryData(key, data);
				}
			}
		},
		onSettled: () => {
			qc.invalidateQueries({ queryKey: ["results", subscriptionId] });
			qc.invalidateQueries({ queryKey: queryKeys.nodes(subscriptionId) });
		},
	});
}

// useImportNodes replaces or appends a subscription's nodes from pasted content.
export function useImportNodes(subscriptionId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (args: string | { content: string; append?: boolean }) => {
			const input = typeof args === "string" ? { content: args } : args;
			return client.checker.ImportNodes(subscriptionId, {
				content: input.content,
				append: input.append ?? false,
			});
		},
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.results(subscriptionId) });
			qc.invalidateQueries({ queryKey: queryKeys.nodes(subscriptionId) });
		},
	});
}

// useRefreshSubscription re-fetches the URL and replaces the node list.
export function useRefreshSubscription(subscriptionId: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: () => client.checker.RefreshSubscription(subscriptionId),
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.results(subscriptionId) });
			qc.invalidateQueries({ queryKey: queryKeys.nodes(subscriptionId) });
		},
	});
}

// useTestFetch dry-runs the subscription fetch; read-only, returns ok/count/error.
export function useTestFetch(subscriptionId: string) {
	return useMutation({
		mutationFn: () => client.checker.TestFetch(subscriptionId),
	});
}
