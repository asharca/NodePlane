import type { Metadata } from "next";
import { SITE_URL } from "@/lib/site";
import { source } from "@/lib/source";
import { DocsShell } from "@/components/docs-shell";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "NodePlane 使用文档",
    template: "%s | NodePlane 使用文档",
  },
  description:
    "面向人和智源办公网的自助准入审批、全网网站访问分析、节点调度与分流规则使用指南。",
  icons: {
    icon: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body>
        <DocsShell tree={source.pageTree}>
          {children}
        </DocsShell>
      </body>
    </html>
  );
}
