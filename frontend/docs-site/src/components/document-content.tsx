import { Suspense, type ComponentProps } from "react";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import { Step, Steps } from "fumadocs-ui/components/steps";
import { Mermaid } from "./mermaid";

const components = {
  ...defaultMdxComponents,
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
