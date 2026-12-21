import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const strictSanitizeSchema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: ["https", "mailto"],
  },
  attributes: {
    ...defaultSchema.attributes,
    a: [...(defaultSchema.attributes?.a ?? []), "rel"],
  },
};

function enforceSafeLinks(node: HastNode): void {
  if (!node.children || node.children.length === 0) {
    return;
  }

  const nextChildren: HastNode[] = [];
  for (const child of node.children) {
    enforceSafeLinks(child);
    if (child.type === "element" && child.tagName === "a") {
      const rawHref = child.properties?.href;
      const href = typeof rawHref === "string" ? rawHref.trim() : "";
      const isAllowedHref =
        href.startsWith("https://") || href.startsWith("mailto:");
      if (!isAllowedHref) {
        // Strip unsafe or empty anchors while keeping safe inner text.
        if (child.children) {
          nextChildren.push(...child.children);
        }
        continue;
      }
      child.properties = {
        ...child.properties,
        href,
        rel: ["noopener", "noreferrer"],
      };
    }
    nextChildren.push(child);
  }
  node.children = nextChildren;
}

function rehypeEnforceSafeLinks() {
  return (tree: HastNode) => {
    enforceSafeLinks(tree);
  };
}

/**
 * Renders untrusted Markdown into sanitized HTML:
 * - Zero raw HTML allowed (remark-rehype omits allowDangerousHtml)
 * - Only https: and mailto: link protocols survive
 * - Every surviving <a> link receives rel="noopener noreferrer"
 */
export async function renderSanitizedMarkdown(markdown: string): Promise<string> {
  if (!markdown) {
    return "";
  }

  const file = await unified()
    .use(remarkParse)
    .use(remarkRehype)
    .use(rehypeSanitize, strictSanitizeSchema)
    .use(rehypeEnforceSafeLinks)
    .use(rehypeStringify)
    .process(markdown);

  return String(file);
}
