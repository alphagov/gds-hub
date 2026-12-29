import { JSON_SCHEMA, load } from "js-yaml";
import { lexer, walkTokens } from "marked";
import { z } from "zod";
import {
  isoDateSchema,
  keySchema,
  PAGE_TYPES,
  sitePathSchema,
  type PageType,
} from "../validation/catalogue.js";
import type { PageFileTarget } from "./manifest.js";

// Reads a page file from the content repository: YAML front matter between
// "---" lines, then the markdown body. The slug comes from the file name and
// the type must match the folder (see manifest.ts), so the address and
// breadcrumbs follow from where the file is.

/** The most old addresses one page can redirect from. */
export const MAX_REDIRECTS_FROM = 20;

// Control characters other than tab never belong in a one-line field.
const ONE_LINE = /^[^\u0000-\u0008\u000a-\u001f\u007f-\u009f]*$/;
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `must be at most ${max} characters`)
    .regex(ONE_LINE, "must be one line of text");

const optionalOneLine = (max: number) =>
  oneLine(max)
    .transform((value) => (value === "" ? null : value))
    .optional();

const frontMatterSchema = z.strictObject({
  title: oneLine(255).min(1, "must not be blank"),
  type: z.enum(PAGE_TYPES),
  summary: z
    .string()
    .trim()
    .max(2000, "must be at most 2000 characters")
    .transform((value) => (value === "" ? null : value))
    .optional(),
  owner: optionalOneLine(255),
  owner_contact: optionalOneLine(500),
  /** The service a service guide is for, by its slug. */
  service: keySchema.optional(),
  last_reviewed: isoDateSchema.optional(),
  published: isoDateSchema.optional(),
  /** Old addresses on this site that should now come here. */
  redirect_from: z.array(sitePathSchema).max(MAX_REDIRECTS_FROM).optional(),
});

/** A page file, read and checked, ready to compare with the database. */
export interface PageDraft {
  readonly slug: string;
  readonly pageType: PageType;
  readonly title: string;
  readonly summary: string | null;
  readonly bodyMarkdown: string;
  readonly ownerName: string | null;
  readonly ownerContact: string | null;
  /** The slug of the service a service guide belongs to. */
  readonly serviceSlug: string | null;
  /** YYYY-MM-DD. */
  readonly lastReviewedAt: string | null;
  /** YYYY-MM-DD. */
  readonly publishedAt: string | null;
  readonly redirectFrom: readonly string[];
}

export type PageFileParse =
  | { readonly ok: true; readonly draft: PageDraft }
  | { readonly ok: false; readonly issues: readonly string[] };

/** Whether markdown has any raw HTML, which a synced page may not. */
export function hasRawHtml(markdown: string): boolean {
  let found = false;
  // walkTokens returns the promises of async extensions. There are none here.
  void walkTokens(lexer(markdown, { gfm: true }), (token) => {
    if (token.type === "html") found = true;
  });
  return found;
}

function readYaml(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    // JSON_SCHEMA reads dates as text and has no custom tags. Duplicate keys are refused.
    return { ok: true, value: load(text, { schema: JSON_SCHEMA }) };
  } catch {
    return { ok: false };
  }
}

/**
 * Reads a page file. The issues name the field and the rule broken, never the
 * value, so they are safe to log and store.
 */
export function parsePageFile(text: string, target: PageFileTarget): PageFileParse {
  const refuse = (...issues: string[]): PageFileParse => ({ ok: false, issues });
  const match = FRONT_MATTER.exec(text);
  if (match === null) return refuse("the page must start with front matter between --- lines");

  const yaml = readYaml(match[1] ?? "");
  if (!yaml.ok) return refuse("the front matter is not valid YAML");
  const result = frontMatterSchema.safeParse(yaml.value);
  if (!result.success) {
    return refuse(
      ...result.error.issues
        .slice(0, 5)
        .map((issue) =>
          `front matter ${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`.slice(
            0,
            200,
          ),
        ),
    );
  }
  const fields = result.data;

  const issues: string[] = [];
  if (fields.type !== target.pageType) {
    issues.push(`front matter type: must be ${target.pageType} for the ${target.folder} folder`);
  }
  if (fields.service !== undefined && fields.type !== "service_guide") {
    issues.push("front matter service: only a service guide can have one");
  }
  const body = text.slice(match[0].length).replace(/\r\n?/g, "\n");
  if (hasRawHtml(body)) issues.push("the page has raw HTML, which is not allowed");
  // Postgres can't store it in text.
  if (body.includes("\u0000")) issues.push("the page has a NUL character, which is not allowed");
  if (issues.length > 0) return refuse(...issues);

  return {
    ok: true,
    draft: {
      slug: target.slug,
      pageType: target.pageType,
      title: fields.title,
      summary: fields.summary ?? null,
      bodyMarkdown: body,
      ownerName: fields.owner ?? null,
      ownerContact: fields.owner_contact ?? null,
      serviceSlug: fields.service ?? null,
      lastReviewedAt: fields.last_reviewed ?? null,
      publishedAt: fields.published ?? null,
      redirectFrom: [...new Set(fields.redirect_from ?? [])],
    },
  };
}
