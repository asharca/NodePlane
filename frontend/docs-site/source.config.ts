import { remarkMdxMermaid } from "fumadocs-core/mdx-plugins";
import { defineConfig, defineDocs } from "fumadocs-mdx/config";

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
