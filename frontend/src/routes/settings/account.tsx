import { zodResolver } from "@hookform/resolvers/zod";
import { createFileRoute } from "@tanstack/react-router";
import type * as React from "react";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { FormField as Field } from "@/components/form-field";
import { RequestError } from "@/components/request-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/client";
import { toast } from "@/lib/toast";
import { useChangePassword, useMe, useUpdateProfile } from "@/queries";

export const Route = createFileRoute("/settings/account")({
	component: AccountSettingsPage,
});

const profileSchema = z.object({
	username: z.string().min(1, "请输入用户名"),
	display_name: z.string(),
	email: z.union([z.string().email("邮箱格式不正确"), z.literal("")]),
});
type ProfileValues = z.infer<typeof profileSchema>;

const passwordSchema = z
	.object({
		current_password: z.string().min(1, "请输入当前密码"),
		new_password: z.string().min(8, "新密码至少需要 8 位字符"),
		confirm_password: z.string().min(1, "请确认新密码"),
	})
	.refine((v) => v.new_password === v.confirm_password, {
		message: "两次输入的密码不一致",
		path: ["confirm_password"],
	});
type PasswordValues = z.infer<typeof passwordSchema>;

function Section({
	title,
	description,
	children,
}: {
	title: string;
	description: string;
	children: React.ReactNode;
}) {
	return (
		<section className="rounded-xl border border-border bg-card/60 p-4 md:p-5">
			<h2 className="font-semibold text-foreground text-sm">{title}</h2>
			<p className="mt-0.5 mb-4 text-muted-foreground text-xs">{description}</p>
			<div className="space-y-3">{children}</div>
		</section>
	);
}

function AccountSettingsPage() {
	const meQuery = useMe();
	const updateMut = useUpdateProfile();
	const passwordMut = useChangePassword();

	const profileForm = useForm<ProfileValues>({
		resolver: zodResolver(profileSchema),
		defaultValues: { username: "", display_name: "", email: "" },
	});
	const passwordForm = useForm<PasswordValues>({
		resolver: zodResolver(passwordSchema),
		defaultValues: {
			current_password: "",
			new_password: "",
			confirm_password: "",
		},
	});

	const me = meQuery.data;
	useEffect(() => {
		if (me) {
			profileForm.reset({
				username: me.username,
				display_name: me.display_name,
				email: me.email,
			});
		}
	}, [me, profileForm]);

	const onProfile = (values: ProfileValues) => {
		updateMut.mutate(values, {
			onSuccess: () => toast.success("个人资料已保存"),
			onError: (e) => toast.error(isApiError(e) ? e.message : "保存失败"),
		});
	};

	const onPassword = (values: PasswordValues) => {
		passwordMut.mutate(
			{
				current_password: values.current_password,
				new_password: values.new_password,
			},
			{
				onSuccess: () => {
					toast.success("登录密码已修改");
					passwordForm.reset();
				},
				onError: (e) => toast.error(isApiError(e) ? e.message : "修改密码失败"),
			},
		);
	};

	if (meQuery.isLoading) {
		return (
			<div className="space-y-3">
				<Skeleton className="h-48 w-full rounded-xl" />
				<Skeleton className="h-48 w-full rounded-xl" />
			</div>
		);
	}

	if (meQuery.isError && !me) {
		return (
			<RequestError
				compact
				title="账号信息加载失败"
				onRetry={() => void meQuery.refetch()}
				retrying={meQuery.isFetching}
			/>
		);
	}

	const pErr = profileForm.formState.errors;
	const wErr = passwordForm.formState.errors;

	return (
		<div className="space-y-4">
			<form onSubmit={profileForm.handleSubmit(onProfile)}>
				<Section
					title="个人资料"
					description="管理您的登录账号名称及联系方式。"
				>
					<Field label="用户名" error={pErr.username?.message}>
						<Input
							{...profileForm.register("username")}
							autoComplete="username"
						/>
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label="显示名称" error={pErr.display_name?.message}>
							<Input {...profileForm.register("display_name")} />
						</Field>
						<Field label="电子邮箱" error={pErr.email?.message}>
							<Input
								{...profileForm.register("email")}
								type="email"
								autoComplete="email"
							/>
						</Field>
					</div>
					<div className="flex items-center justify-end gap-2 pt-1">
						{profileForm.formState.isDirty && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={updateMut.isPending}
								onClick={() =>
									me &&
									profileForm.reset({
										username: me.username,
										display_name: me.display_name,
										email: me.email,
									})
								}
							>
								还原
							</Button>
						)}
						<Button
							type="submit"
							variant="default"
							loading={updateMut.isPending}
							disabled={!profileForm.formState.isDirty}
						>
							保存资料
						</Button>
					</div>
				</Section>
			</form>

			<form onSubmit={passwordForm.handleSubmit(onPassword)}>
				<input
					type="text"
					name="username"
					autoComplete="username"
					value={me?.username ?? ""}
					readOnly
					tabIndex={-1}
					aria-hidden="true"
					className="sr-only"
				/>
				<Section
					title="修改密码"
					description="更新用于本地登录控制面板的密码。"
				>
					<Field label="当前密码" error={wErr.current_password?.message}>
						<Input
							type="password"
							autoComplete="current-password"
							{...passwordForm.register("current_password")}
						/>
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label="新密码" error={wErr.new_password?.message}>
							<Input
								type="password"
								autoComplete="new-password"
								{...passwordForm.register("new_password")}
							/>
						</Field>
						<Field label="确认新密码" error={wErr.confirm_password?.message}>
							<Input
								type="password"
								autoComplete="new-password"
								{...passwordForm.register("confirm_password")}
							/>
						</Field>
					</div>
					<div className="flex justify-end pt-1">
						<Button
							type="submit"
							variant="default"
							loading={passwordMut.isPending}
							disabled={!passwordForm.formState.isDirty}
						>
							修改密码
						</Button>
					</div>
				</Section>
			</form>
		</div>
	);
}
