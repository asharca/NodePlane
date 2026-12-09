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

export default async function Page({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const { slug } = await params;
  const page = source.getPage(slug);
  if (!page) notFound();
  const markdownPath = `/markdown/${page.slugs.join("/")}.md`;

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

export function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const page = source.getPage(slug);
  if (!page) return {};
  return {
    title: page.data.title,
    description: page.data.description,
  };
}
