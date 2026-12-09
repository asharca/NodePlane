import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "../lib/client";
import type { notify } from "../lib/client.gen";
import { queryKeys } from "./queryKeys";

export function useNotifyChannels() {
	return useQuery({
		queryKey: queryKeys.notifyChannels(),
		queryFn: () => client.notify.ListChannels(),
	});
}

export function useCreateNotifyChannel() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (p: notify.CreateChannelParams) =>
			client.notify.CreateChannel(p),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: queryKeys.notifyChannels() }),
	});
}

export function useUpdateNotifyChannel() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (args: { id: string; params: notify.UpdateChannelParams }) =>
			client.notify.UpdateChannel(args.id, args.params),
		onMutate: async (args) => {
			await qc.cancelQueries({ queryKey: queryKeys.notifyChannels() });
			const prev = qc.getQueryData<notify.ListChannelsResponse>(
				queryKeys.notifyChannels(),
			);
			if (prev) {
				qc.setQueryData<notify.ListChannelsResponse>(
					queryKeys.notifyChannels(),
					{
						...prev,
						channels: prev.channels.map((ch) =>
							ch.id === args.id
								? {
										...ch,
										name: args.params.name,
										config: args.params.config,
										enabled: args.params.enabled,
										on_check_complete: args.params.on_check_complete,
										unlock_cron: args.params.unlock_cron,
										platform_alerts: args.params.platform_alerts,
									}
								: ch,
						),
					},
				);
			}
			return { prev };
		},
		onError: (_err, _args, ctx) => {
			if (ctx?.prev) qc.setQueryData(queryKeys.notifyChannels(), ctx.prev);
		},
		onSettled: () =>
			qc.invalidateQueries({ queryKey: queryKeys.notifyChannels() }),
	});
}

export function useDeleteNotifyChannel() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.notify.DeleteChannel(id),
		onMutate: async (id) => {
			await qc.cancelQueries({ queryKey: queryKeys.notifyChannels() });
			const prev = qc.getQueryData<notify.ListChannelsResponse>(
				queryKeys.notifyChannels(),
			);
			if (prev) {
				qc.setQueryData<notify.ListChannelsResponse>(
					queryKeys.notifyChannels(),
					{
						...prev,
						channels: prev.channels.filter((ch) => ch.id !== id),
					},
				);
			}
			return { prev };
		},
		onError: (_err, _id, ctx) => {
			if (ctx?.prev) qc.setQueryData(queryKeys.notifyChannels(), ctx.prev);
		},
		onSettled: () =>
			qc.invalidateQueries({ queryKey: queryKeys.notifyChannels() }),
	});
}

export function useTestNotifyChannel() {
	return useMutation({
		mutationFn: async (args: {
			id: string;
			params: notify.TestChannelParams;
		}) => {
			const result = await client.notify.TestChannel(args.id, args.params);
			if (!result.ok)
				throw new Error(result.error || "Notification delivery failed");
			return result;
		},
	});
}
