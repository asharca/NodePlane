import { type Metadata } from "next";
import { notFound } from "next/navigation";
import {
  DocsPage,
  DocsBody,
  DocsTitle,
  DocsDescription,
  MarkdownCopyButton,
} from "fumadocs-ui/layouts/docs/page";
import { source } from "@/lib/source";
import { sitePath } from "@/lib/site";
import { DocumentContent } from "@/components/document-content";

const overviewSlug = ["guides", "overview"];

export default function HomePage() {
  const page = source.getPage(overviewSlug);
  if (!page) notFound();
  const markdownPath = `/markdown/${overviewSlug.join("/")}.md`;

  return (
    <DocsPage
      toc={page.data.toc}
      tableOfContent={{ enabled: true }}
      tableOfContentPopover={{ enabled: true }}
    >
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <div className="flex flex-wrap items-center gap-2 border-b pb-4">
        <MarkdownCopyButton markdownUrl={sitePath(markdownPath)} />
      </div>
      <DocsBody>
        <DocumentContent body={page.data.body} />
      </DocsBody>
    </DocsPage>
  );
}

export function generateMetadata(): Metadata {
  const page = source.getPage(overviewSlug);
  if (!page) return {};
  return {
    title: page.data.title,
    description: page.data.description,
  };
}
