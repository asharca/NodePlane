import { Step, Steps } from "fumadocs-ui/components/steps";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { type ComponentProps, Suspense } from "react";
import { sitePath } from "@/lib/site";
import { Mermaid } from "./mermaid";

const components = {
	...defaultMdxComponents,
	img: ({ src, alt, className, ...props }: ComponentProps<"img">) => (
		<img
			{...props}
			src={typeof src === "string" ? sitePath(src) : src}
			alt={alt ?? ""}
			loading="lazy"
			className={`my-4 w-full rounded-xl border border-fd-border shadow-sm ${className ?? ""}`}
		/>
	),
	Tab,
	Tabs,
	Step,
	Steps,
	Mermaid: ({ chart }: { chart: string }) => (
		<Suspense>
			<Mermaid chart={chart} />
		</Suspense>
	),
};

export function DocumentContent({
	body: Body,
}: {
	body: React.ComponentType<{ components: typeof components }>;
}) {
	return <Body components={components} />;
}
