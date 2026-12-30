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

const INTERNAL_HREF_PROP = "dataTaroInternalHref";

function isSafeRelativeHref(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//") && !href.includes("\\");
}

function stashSafeRelativeLinks(node: HastNode): void {
  if (!node.children || node.children.length === 0) {
    return;
  }
  for (const child of node.children) {
    if (child.type === "element" && child.tagName === "a") {
      const rawHref = child.properties?.href;
      const href = typeof rawHref === "string" ? rawHref.trim() : "";
      if (isSafeRelativeHref(href)) {
        child.properties = {
          ...child.properties,
          [INTERNAL_HREF_PROP]: href,
        };
      }
    }
    stashSafeRelativeLinks(child);
  }
}

function rehypeStashSafeRelativeLinks() {
  return (tree: HastNode) => {
    stashSafeRelativeLinks(tree);
  };
}

function enforceSafeLinks(node: HastNode, allowRelativePaths: boolean): void {
  if (!node.children || node.children.length === 0) {
    return;
  }

  const nextChildren: HastNode[] = [];
  for (const child of node.children) {
    enforceSafeLinks(child, allowRelativePaths);
    if (child.type === "element" && child.tagName === "a") {
      const stashed = child.properties?.[INTERNAL_HREF_PROP];
      const rawHref = child.properties?.href;
      const href = typeof rawHref === "string" ? rawHref.trim() : "";

      if (
        allowRelativePaths &&
        typeof stashed === "string" &&
        isSafeRelativeHref(stashed)
      ) {
        const restProps = { ...(child.properties ?? {}) };
        delete restProps[INTERNAL_HREF_PROP];
        child.properties = {
          ...restProps,
          href: stashed,
        };
        nextChildren.push(child);
        continue;
      }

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

function rehypeEnforceSafeLinks(opts?: { allowRelativePaths?: boolean }) {
  const allowRelativePaths = Boolean(opts?.allowRelativePaths);
  return (tree: HastNode) => {
    enforceSafeLinks(tree, allowRelativePaths);
  };
}

/**
 * Renders untrusted Markdown into sanitized HTML:
 * - Zero raw HTML allowed (remark-rehype omits allowDangerousHtml)
 * - Only https: and mailto: link protocols survive (relative paths only when explicitly opted in for trusted local docs)
 * - Every external <a> link receives rel="noopener noreferrer"
 */
export async function renderSanitizedMarkdown(
  markdown: string,
  options?: { allowRelativePaths?: boolean },
): Promise<string> {
  if (!markdown) {
    return "";
  }

  const allowRelativePaths = Boolean(options?.allowRelativePaths);
  const sanitizeSchema = allowRelativePaths
    ? {
        ...strictSanitizeSchema,
        attributes: {
          ...strictSanitizeSchema.attributes,
          a: [
            ...(strictSanitizeSchema.attributes?.a ?? []),
            INTERNAL_HREF_PROP,
          ],
        },
      }
    : strictSanitizeSchema;

  const processor = unified().use(remarkParse).use(remarkRehype);
  if (allowRelativePaths) {
    processor.use(rehypeStashSafeRelativeLinks);
  }
  const file = await processor
    .use(rehypeSanitize, sanitizeSchema)
    .use(rehypeEnforceSafeLinks, { allowRelativePaths })
    .use(rehypeStringify)
    .process(markdown);

  return String(file);
}
