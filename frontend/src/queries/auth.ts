import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "../lib/client";
import type { auth } from "../lib/client.gen";
import { queryKeys } from "./queryKeys";

export function useAuthConfig() {
	return useQuery({
		queryKey: queryKeys.authConfig(),
		queryFn: () => client.auth.AuthConfig(),
		staleTime: 60_000,
	});
}

export function useMe() {
	return useQuery({
		queryKey: queryKeys.me(),
		queryFn: () => client.auth.Me(),
		retry: false,
		staleTime: Number.POSITIVE_INFINITY,
	});
}

export function useLogin() {
	return useMutation({
		mutationFn: (p: auth.LoginParams) => client.auth.Login(p),
	});
}

export function useExchangeOIDC() {
	return useMutation({
		mutationFn: (p: auth.ExchangeOIDCParams) => client.auth.ExchangeOIDC(p),
	});
}

export function useRegister() {
	return useMutation({
		mutationFn: (p: auth.RegisterParams) => client.auth.Register(p),
	});
}

export function useUpdateProfile() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (p: auth.UpdateProfileParams) => client.auth.UpdateProfile(p),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.me() }),
	});
}

export function useChangePassword() {
	return useMutation({
		mutationFn: (p: auth.ChangePasswordParams) => client.auth.ChangePassword(p),
	});
}

export function useAdminUsers() {
	return useQuery({
		queryKey: queryKeys.adminUsers(),
		queryFn: () => client.auth.AdminListUsers(),
	});
}

export function useAdminUpdateUserRole() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, role }: { id: string; role: "admin" | "user" }) =>
			client.auth.AdminUpdateUserRole(id, { role }),
		onSuccess: () => {
			void qc.invalidateQueries({ queryKey: queryKeys.adminUsers() });
			void qc.invalidateQueries({ queryKey: queryKeys.me() });
		},
	});
}
