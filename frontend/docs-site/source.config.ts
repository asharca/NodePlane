import { defineDocs, defineConfig } from "fumadocs-mdx/config";
import { remarkMdxMermaid } from "fumadocs-core/mdx-plugins";

export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    postprocess: { includeProcessedMarkdown: { headingIds: false } },
  },
});

export default defineConfig({
  mdxOptions: {
    remarkPlugins: (defaults) => [...defaults, remarkMdxMermaid],
    remarkImageOptions: { useImport: false },
  },
});
