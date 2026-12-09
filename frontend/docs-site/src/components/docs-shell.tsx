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
          displayName: "简体中文",
          "Ask AI(AI chat button)": "询问 AI",
          "Back to Home(404 page)": "返回首页",
          "Choose a language(language switcher)": "选择语言",
          "Choose a language(language switcher)(aria-label)": "选择语言",
          "Close Banner(banner)(aria-label)": "关闭横幅",
          "Close Search(search dialog)(aria-label)": "关闭搜索",
          "Close Sidebar(aria-label)": "关闭目录",
          "Close Sidebar(sidebar)(aria-label)": "关闭目录",
          "Collapse Sidebar(sidebar)(aria-label)": "收起目录",
          "Copied Anchor Link(heading anchor)(aria-label)": "已复制标题链接",
          "Copied Link(accordion)(aria-label)": "已复制链接",
          "Copied Markdown(page actions)": "已复制 Markdown",
          "Copied Text(code block)(aria-label)": "已复制代码",
          "Copy Anchor Link(heading anchor)(aria-label)": "复制标题链接",
          "Copy Link(accordion)(aria-label)": "复制链接",
          "Copy Markdown(page actions)": "复制 Markdown",
          "Copy Text(code block)(aria-label)": "复制代码",
          "Dark(theme switcher)(aria-label)": "深色",
          "Default(type table)": "默认值",
          "Edit on GitHub(edit page)": "在 GitHub 上编辑",
          "Hide Sidebar(sidebar)": "隐藏目录",
          "Last updated on(page footer)": "最后更新于",
          "Layout Tab(layout tab trigger)": "布局标签",
          "Light(theme switcher)(aria-label)": "浅色",
          "Next Page(pagination)": "下一页",
          "No Headings(table of contents)": "本页无标题",
          "No results found(search dialog)": "没有找到相关文档",
          "On this page(table of contents)": "本页目录",
          "Open Search(search trigger)(aria-label)": "搜索文档",
          "Open Sidebar(sidebar)(aria-label)": "打开目录",
          "Open in ChatGPT(page actions)": "在 ChatGPT 中打开",
          "Open in Claude(page actions)": "在 Claude 中打开",
          "Open in Cursor(page actions)": "在 Cursor 中打开",
          "Open in GitHub(page actions)": "在 GitHub 中打开",
          "Open in Scira AI(page actions)": "在 Scira AI 中打开",
          "Open(page actions)": "打开",
          "Page Not Found(404 page)": "页面未找到",
          "Parameters(type table)": "参数",
          "Previous Page(pagination)": "上一页",
          "Prop(type table)": "属性",
          "Read {url}, I want to ask questions about it.(page actions)": "请阅读 {url}，我想围绕它提问。",
          "Returns(type table)": "返回值",
          "Search(search dialog)": "搜索文档",
          "Search(search trigger)": "搜索文档",
          "Show Sidebar(sidebar)": "显示目录",
          "System(theme switcher)(aria-label)": "跟随系统",
          "Table of Contents(inline table of contents)": "本页目录",
          "The page you are looking for might have been removed, had its name changed, or is temporarily unavailable.(404 page)": "您访问的文档页面可能已被移除、重命名或暂时不可用。",
          "Toggle Menu(mobile menu)(aria-label)": "切换菜单",
          "Toggle Theme(theme switcher)(aria-label)": "切换主题",
          "Type(type table)": "类型",
          "View as Markdown(page actions)": "以 Markdown 查看",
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
