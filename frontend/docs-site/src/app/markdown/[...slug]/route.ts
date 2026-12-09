import { source } from "@/lib/source";
import { docs } from "../../../../.source/server";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return source.getPages().map((page) => ({
    slug: [...page.slugs.slice(0, -1), `${page.slugs.at(-1)}.md`],
  }));
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string[] }> },
) {
  const { slug } = await params;
  const path = slug.join("/");

  const page = source
    .getPages()
    .find((p) => `${p.slugs.join("/")}.md` === path);
  if (!page)
    return new Response("Not found", { status: 404 });

  // Match the doc collection entry by its virtual path for processed markdown
  const doc = docs.docs.find((d) => d.info.path === page.path);

  const content = doc
    ? await doc.getText("processed")
    : `# ${page.data.title}\n\n${page.data.description ?? ""}`;

  return new Response(content, {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
}
