import { zodResolver } from "@hookform/resolvers/zod";
import { createFileRoute } from "@tanstack/react-router";
import { Mail } from "lucide-react";
import type * as React from "react";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { FormField as Field } from "@/components/form-field";
import { RequestError } from "@/components/request-state";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { UnsavedChangesBar } from "@/components/ui/unsaved-bar";
import { isApiError } from "@/lib/client";
import { toast } from "@/lib/toast";
import { useSettings, useUpdateSettings } from "@/queries";

export const Route = createFileRoute("/settings/general")({
	component: GeneralSettingsPage,
});

const httpUrl = z
	.string()
	.url("请输入有效的 URL")
	.refine((u) => u.startsWith("http"), "URL 必须以 http:// 或 https:// 开头");

const speedTestUrls = z.string().refine((val) => {
	const trimmed = val.trim();
	if (!trimmed) return true;
	return trimmed
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)
		.every((part) => {
			try {
				const u = new URL(part);
				return u.protocol === "http:" || u.protocol === "https:";
			} catch {
				return false;
			}
		});
}, "留空以启用默认多 CDN 测速，或填写逗号分隔的 http(s) URL");

const formSchema = z.object({
	latency_test_url: httpUrl,
	speed_test_url: speedTestUrls,
	upload_test_url: z.union([httpUrl, z.literal("")]),
	smtp_host: z.string(),
	smtp_port: z.number().int().min(0).max(65535),
	smtp_user: z.string(),
	smtp_pass: z.string(),
	from: z.string(),
});

type FormValues = z.infer<typeof formSchema>;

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

function GeneralSettingsPage() {
	const settingsQuery = useSettings();
	const updateMut = useUpdateSettings();

	const form = useForm<FormValues>({
		resolver: zodResolver(formSchema),
		defaultValues: {
			latency_test_url: "",
			speed_test_url: "",
			upload_test_url: "",
			smtp_host: "",
			smtp_port: 587,
			smtp_user: "",
			smtp_pass: "",
			from: "",
		},
	});

	const loaded = settingsQuery.data;
	useEffect(() => {
		if (loaded) {
			form.reset({
				latency_test_url: loaded.latency_test_url,
				speed_test_url: loaded.speed_test_url,
				upload_test_url: loaded.upload_test_url,
				smtp_host: loaded.email_config.smtp_host,
				smtp_port: loaded.email_config.smtp_port,
				smtp_user: loaded.email_config.smtp_user,
				smtp_pass: loaded.email_config.smtp_pass,
				from: loaded.email_config.from,
			});
		}
	}, [loaded, form]);

	const onSubmit = (values: FormValues) => {
		if (!loaded) return;
		updateMut.mutate(
			{
				...loaded,
				latency_test_url: values.latency_test_url,
				speed_test_url: values.speed_test_url,
				upload_test_url: values.upload_test_url,
				email_config: {
					smtp_host: values.smtp_host,
					smtp_port: values.smtp_port,
					smtp_user: values.smtp_user,
					smtp_pass: values.smtp_pass,
					from: values.from,
				},
			},
			{
				onSuccess: () => toast.success("设置已保存"),
				onError: (e) => toast.error(isApiError(e) ? e.message : "保存失败"),
			},
		);
	};

	if (settingsQuery.isLoading) {
		return (
			<div className="space-y-3">
				<Skeleton className="h-40 w-full rounded-xl" />
				<Skeleton className="h-56 w-full rounded-xl" />
			</div>
		);
	}

	if (settingsQuery.isError && !loaded) {
		return (
			<RequestError
				compact
				title="常规设置加载失败"
				onRetry={() => void settingsQuery.refetch()}
				retrying={settingsQuery.isFetching}
			/>
		);
	}

	const errors = form.formState.errors;
	const smtpConfigured = Boolean(loaded?.email_config.smtp_host);
	const resetToLoaded = () => {
		if (!loaded) return;
		form.reset({
			latency_test_url: loaded.latency_test_url,
			speed_test_url: loaded.speed_test_url,
			upload_test_url: loaded.upload_test_url,
			smtp_host: loaded.email_config.smtp_host,
			smtp_port: loaded.email_config.smtp_port,
			smtp_user: loaded.email_config.smtp_user,
			smtp_pass: loaded.email_config.smtp_pass,
			from: loaded.email_config.from,
		});
	};

	return (
		<form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
			<Section
				title="连通性与测速配置"
				description="节点检测期间用于测量延迟及上/下行带宽的默认测试地址。"
			>
				<Field label="延迟测速 URL" error={errors.latency_test_url?.message}>
					<Input
						{...form.register("latency_test_url")}
						className="font-mono text-xs"
						placeholder="https://www.gstatic.com/generate_204"
					/>
				</Field>
				<div className="grid gap-3 sm:grid-cols-2">
					<div className="space-y-1">
						<Field label="下载测速 URL" error={errors.speed_test_url?.message}>
							<Input
								{...form.register("speed_test_url")}
								className="font-mono text-xs"
								placeholder="留空即启用内置 3 CDN 测速（Cloudflare / Google / GitHub）"
							/>
						</Field>
						<p className="text-muted-foreground text-xs">
							留空使用内置 3 CDN 并发基准测速（Cloudflare + Google +
							GitHub/Fastly），也支持逗号分隔自定义多个测速 URL。
						</p>
					</div>
					<Field
						label="上传测速 URL（可选）"
						error={errors.upload_test_url?.message}
					>
						<Input
							{...form.register("upload_test_url")}
							className="font-mono text-xs"
						/>
					</Field>
				</div>
			</Section>

			<Disclosure
				icon={<Mail className="size-3.5" />}
				title="邮件服务 (SMTP)"
				summary={
					smtpConfigured
						? `已配置：${loaded?.email_config.smtp_host}:${loaded?.email_config.smtp_port}`
						: "未配置（仅使用邮件通知渠道时需要）"
				}
				defaultOpen={smtpConfigured}
			>
				<p className="mb-3 text-muted-foreground text-xs">
					用于邮件通知渠道发送报告，具体收件人请在「通知渠道」标签页中按渠道配置。
				</p>
				<div className="space-y-3">
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label="SMTP 主机" error={errors.smtp_host?.message}>
							<Input
								{...form.register("smtp_host")}
								placeholder="smtp.example.com"
							/>
						</Field>
						<Field label="SMTP 端口" error={errors.smtp_port?.message}>
							<Input
								type="number"
								{...form.register("smtp_port", { valueAsNumber: true })}
							/>
						</Field>
						<Field label="用户名" error={errors.smtp_user?.message}>
							<Input {...form.register("smtp_user")} autoComplete="off" />
						</Field>
						<Field label="密码" error={errors.smtp_pass?.message}>
							<Input
								type="password"
								{...form.register("smtp_pass")}
								autoComplete="new-password"
							/>
						</Field>
					</div>
					<Field label="发件人地址" error={errors.from?.message}>
						<Input
							{...form.register("from")}
							placeholder="NodePlane <noreply@example.com>"
						/>
					</Field>
				</div>
			</Disclosure>

			<UnsavedChangesBar
				dirty={form.formState.isDirty}
				saving={updateMut.isPending}
				saveLabel="保存设置"
				submitButton
				onReset={resetToLoaded}
			/>

			{!form.formState.isDirty && (
				<div className="flex justify-end">
					<Button
						type="submit"
						variant="default"
						loading={updateMut.isPending}
						disabled={!form.formState.isDirty}
					>
						保存设置
					</Button>
				</div>
			)}
		</form>
	);
}
