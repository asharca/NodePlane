import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "../lib/client";
import type { checker } from "../lib/client.gen";
import { queryKeys } from "./queryKeys";

export function useRules() {
	return useQuery({
		queryKey: queryKeys.platformRules(),
		queryFn: () => client.checker.ListRules(),
	});
}

export function useTestNodes() {
	return useQuery({
		queryKey: queryKeys.testNodes(),
		queryFn: () => client.checker.ListTestNodes(),
	});
}

export function useCreateRule() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (p: checker.CreateRuleParams) => client.checker.CreateRule(p),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: queryKeys.platformRules() }),
	});
}

export function useUpdateRule() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (args: { id: string; params: checker.UpdateRuleParams }) =>
			client.checker.UpdateRule(args.id, args.params),
		onMutate: async (args) => {
			await qc.cancelQueries({ queryKey: queryKeys.platformRules() });
			const prev = qc.getQueryData<checker.ListRulesResponse>(
				queryKeys.platformRules(),
			);
			if (prev) {
				qc.setQueryData<checker.ListRulesResponse>(queryKeys.platformRules(), {
					...prev,
					rules: prev.rules
						.map((r) =>
							r.id === args.id
								? {
										...r,
										name: args.params.name,
										icon: args.params.icon,
										enabled: args.params.enabled,
										rule_type: args.params.rule_type,
										definition: args.params.definition,
										sort_order: args.params.sort_order,
									}
								: r,
						)
						.sort((a, b) => a.sort_order - b.sort_order),
				});
			}
			return { prev };
		},
		onError: (_err, _args, ctx) => {
			if (ctx?.prev) qc.setQueryData(queryKeys.platformRules(), ctx.prev);
		},
		onSettled: () =>
			qc.invalidateQueries({ queryKey: queryKeys.platformRules() }),
	});
}

export function useDeleteRule() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.checker.DeleteRule(id),
		onMutate: async (id) => {
			await qc.cancelQueries({ queryKey: queryKeys.platformRules() });
			const prev = qc.getQueryData<checker.ListRulesResponse>(
				queryKeys.platformRules(),
			);
			if (prev) {
				qc.setQueryData<checker.ListRulesResponse>(queryKeys.platformRules(), {
					...prev,
					rules: prev.rules.filter((r) => r.id !== id),
				});
			}
			return { prev };
		},
		onError: (_err, _id, ctx) => {
			if (ctx?.prev) qc.setQueryData(queryKeys.platformRules(), ctx.prev);
		},
		onSettled: () =>
			qc.invalidateQueries({ queryKey: queryKeys.platformRules() }),
	});
}

export function useResetRule() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.checker.ResetRule(id),
		onSuccess: () =>
			qc.invalidateQueries({ queryKey: queryKeys.platformRules() }),
	});
}

export function useTestRule() {
	return useMutation({
		mutationFn: (p: checker.TestRuleParams) => client.checker.TestRule(p),
	});
}
