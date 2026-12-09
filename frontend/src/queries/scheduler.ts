import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "../lib/client";
import type { scheduler } from "../lib/client.gen";
import { queryKeys } from "./queryKeys";

export function useScheduledJobs() {
	return useQuery({
		queryKey: queryKeys.scheduler(),
		queryFn: () => client.scheduler.List(),
	});
}

export function useCreateScheduledJob() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (p: scheduler.CreateParams) => client.scheduler.Create(p),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.scheduler() }),
	});
}

export function useDeleteScheduledJob() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.scheduler.Delete(id),
		onMutate: async (id) => {
			await qc.cancelQueries({ queryKey: queryKeys.scheduler() });
			const prev = qc.getQueryData<scheduler.ListResponse>(
				queryKeys.scheduler(),
			);
			if (prev) {
				qc.setQueryData<scheduler.ListResponse>(queryKeys.scheduler(), {
					...prev,
					jobs: prev.jobs.filter((job) => job.id !== id),
				});
			}
			return { prev };
		},
		onError: (_err, _id, ctx) => {
			if (ctx?.prev) qc.setQueryData(queryKeys.scheduler(), ctx.prev);
		},
		onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.scheduler() }),
	});
}

export function useSetScheduleEnabled() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (args: { id: string; enabled: boolean }) =>
			client.scheduler.SetEnabled(args.id, { enabled: args.enabled }),
		onMutate: async (args) => {
			await qc.cancelQueries({ queryKey: queryKeys.scheduler() });
			const prev = qc.getQueryData<scheduler.ListResponse>(
				queryKeys.scheduler(),
			);
			if (prev) {
				qc.setQueryData<scheduler.ListResponse>(queryKeys.scheduler(), {
					...prev,
					jobs: prev.jobs.map((job) =>
						job.id === args.id ? { ...job, enabled: args.enabled } : job,
					),
				});
			}
			return { prev };
		},
		onError: (_err, _args, ctx) => {
			if (ctx?.prev) qc.setQueryData(queryKeys.scheduler(), ctx.prev);
		},
		onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.scheduler() }),
	});
}
