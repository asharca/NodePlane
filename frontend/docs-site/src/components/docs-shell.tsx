"use client";

import { RootProvider } from "fumadocs-ui/provider/next";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import type { Root } from "fumadocs-core/page-tree";
import { sitePath } from "@/lib/site";

export function DocsShell({
  tree,
  children,
}: {
  tree: Root;
  children: React.ReactNode;
}) {
  return (
    <RootProvider
      i18n={{
        locale: "zh",
        translations: {
          "Search(search trigger)": "搜索文档",
          "Open Search(search trigger)(aria-label)": "搜索文档",
          "Search(search dialog)": "搜索文档",
          "No results found(search dialog)": "没有找到相关文档",
          "Close Search(search dialog)(aria-label)": "关闭搜索",
          "On this page(table of contents)": "本页目录",
          "Next Page(pagination)": "下一页",
          "Previous Page(pagination)": "上一页",
          "Open Sidebar(sidebar)(aria-label)": "打开目录",
          "Close Sidebar(sidebar)(aria-label)": "关闭目录",
          "Collapse Sidebar(sidebar)(aria-label)": "收起目录",
          "Toggle Theme(theme switcher)(aria-label)": "切换主题",
          "Light(theme switcher)(aria-label)": "浅色",
          "Dark(theme switcher)(aria-label)": "深色",
          "System(theme switcher)(aria-label)": "跟随系统",
          "Copy Markdown(page actions)": "复制 Markdown",
          "Copied Markdown(page actions)": "已复制 Markdown",
          "Copy Text(code block)(aria-label)": "复制代码",
          "Copied Text(code block)(aria-label)": "已复制代码",
          "Table of Contents(inline table of contents)": "本页目录",
          "No Headings(table of contents)": "本页无标题",
        },
      }}
      search={{
        options: { type: "static", api: sitePath("/search") },
      }}
    >
      <div lang="zh-CN">
        <DocsLayout
          nav={{
            title: "NodePlane · 使用文档",
            url: "/",
          }}
          links={[
            { text: "返回控制台", url: "https://np.rhzy.ai/", external: true },
            { text: "自助门户", url: "https://np.rhzy.ai/portal", external: true },
          ]}
          tree={tree}
        >
          {children}
        </DocsLayout>
      </div>
    </RootProvider>
  );
}
