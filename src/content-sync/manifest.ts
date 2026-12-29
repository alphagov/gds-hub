import { z } from "zod";
import { MAX_SLUG_LENGTH, type PageType } from "../validation/catalogue.js";

// The manifest the content repository's workflow uploads last, as
// manifests/<environment>/<commit SHA>.json. It lists every page and image at
// that commit. This schema is the contract: the content repository's
// schema/manifest.schema.json is derived from it (z.toJSONSchema), and both
// the Lambda and the Hub check every manifest against it.

export const CONTENT_SYNC_ENVIRONMENTS = ["development", "production"] as const;
export type ContentSyncEnvironment = (typeof CONTENT_SYNC_ENVIRONMENTS)[number];

/** `apply` syncs a commit. `reset` makes the synced pages match it exactly, with no removal limit. */
export const CONTENT_SYNC_MODES = ["apply", "reset"] as const;
export type ContentSyncMode = (typeof CONTENT_SYNC_MODES)[number];

/**
 * The content repository's folders, and the page type each one holds. The
 * Hub owns this list: the content repository's schema/sections.json is a copy.
 * A page's front matter `type` must match its folder.
 */
export const CONTENT_SECTION_FOLDERS = {
  policies: "policy",
  "service-guides": "service_guide",
  guidance: "guidance",
  general: "general",
  "whats-new": "whats_new",
} as const satisfies Record<string, PageType>;

export type ContentSectionFolder = keyof typeof CONTENT_SECTION_FOLDERS;

/** Image file types the sync accepts, by extension. SVG is never one: it can carry script. */
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"] as const;

export const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
export const MAX_MANIFEST_FILES = 5000;
export const MAX_PAGE_BYTES = 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** The most all the files in one manifest may add up to. */
export const MAX_MANIFEST_TOTAL_BYTES = 512 * 1024 * 1024;
/**
 * The most the page files may add up to. A run holds every page it reads in
 * memory, on a task that also serves readers, so this is far below the total.
 */
export const MAX_MANIFEST_PAGE_BYTES = 64 * 1024 * 1024;
export const MAX_PATH_LENGTH = 300;
/** The length of content_sync_runs.claimed_subject. */
export const MAX_SUBJECT_LENGTH = 200;
/** The longest commit message line read before it is tidied and cut to MAX_SUBJECT_LENGTH. */
const MAX_RAW_SUBJECT_LENGTH = 2000;
/** How many of a refused manifest's issues are reported. */
const MAX_ISSUES = 5;
/** Image folders may have subfolders, up to this many below images/<section>/. */
const MAX_IMAGE_SUBFOLDERS = 4;

/** 64 lower-case hex characters. */
export const MANIFEST_SHA256 = /^[0-9a-f]{64}$/;
export const COMMIT_SHA = /^[0-9a-f]{40}$/;

const FOLDERS = Object.keys(CONTENT_SECTION_FOLDERS) as ContentSectionFolder[];
const FOLDER_PATTERN = FOLDERS.map((folder) => folder.replaceAll("-", "\\-")).join("|");
const PAGE_PATH = new RegExp(`^(${FOLDER_PATTERN})/([a-z0-9]+(?:-[a-z0-9]+)*)\\.md$`);
// Each part starts with a letter or digit, so "." and ".." can never be one.
const PATH_PART = "[A-Za-z0-9][A-Za-z0-9._-]*";
const IMAGE_PATH = new RegExp(
  `^images/(?:${FOLDER_PATTERN})/(?:${PATH_PART}/){0,${MAX_IMAGE_SUBFOLDERS}}${PATH_PART}\\.(?:${IMAGE_EXTENSIONS.join("|")})$`,
  "i",
);
// Control characters, and the Unicode controls that can make text read
// differently from how it is stored.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Where a page file goes: its page type, from the folder, and its slug, from the file name. */
export interface PageFileTarget {
  readonly folder: ContentSectionFolder;
  readonly pageType: PageType;
  readonly slug: string;
}

/** The page type and slug of a page file's path, or undefined if it isn't a page's path. */
export function pageFileTarget(path: string): PageFileTarget | undefined {
  const match = PAGE_PATH.exec(path);
  if (match === null) return undefined;
  const [, folder = "", slug = ""] = match;
  if (slug.length > MAX_SLUG_LENGTH || !Object.hasOwn(CONTENT_SECTION_FOLDERS, folder)) {
    return undefined;
  }
  const known = folder as ContentSectionFolder;
  return { folder: known, pageType: CONTENT_SECTION_FOLDERS[known], slug };
}

export function isImagePath(path: string): boolean {
  return IMAGE_PATH.test(path);
}

/**
 * The first line of a commit message, as safe to store and show: control
 * characters removed, spaces tidied, and cut to MAX_SUBJECT_LENGTH.
 */
export function tidySubject(text: string): string {
  const [firstLine = ""] = text.split(/\r\n|\r|\n/, 1);
  return firstLine
    .replace(CONTROL_CHARACTERS, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SUBJECT_LENGTH)
    .trim();
}

const subjectSchema = z.string().max(MAX_RAW_SUBJECT_LENGTH).transform(tidySubject);

export const manifestFileSchema = z
  .strictObject({
    /** Relative to the repository's root, with forward slashes, for example "policies/leave.md". */
    path: z.string().min(1).max(MAX_PATH_LENGTH),
    sha256: z.string().regex(MANIFEST_SHA256, "must be 64 lower-case hex characters"),
    size: z.number().int().min(0),
    kind: z.enum(["page", "image"]),
  })
  .superRefine((file, context) => {
    if (file.kind === "page") {
      if (pageFileTarget(file.path) === undefined) {
        context.addIssue({
          code: "custom",
          path: ["path"],
          message: `must be <section folder>/<slug>.md, in one of: ${FOLDERS.join(", ")}`,
        });
      }
      if (file.size > MAX_PAGE_BYTES) {
        context.addIssue({
          code: "custom",
          path: ["size"],
          message: `a page must be at most ${MAX_PAGE_BYTES} bytes`,
        });
      }
      return;
    }
    if (!isImagePath(file.path)) {
      context.addIssue({
        code: "custom",
        path: ["path"],
        message: `must be images/<section folder>/<name>, of type ${IMAGE_EXTENSIONS.join(", ")}`,
      });
    }
    if (file.size > MAX_IMAGE_BYTES) {
      context.addIssue({
        code: "custom",
        path: ["size"],
        message: `an image must be at most ${MAX_IMAGE_BYTES} bytes`,
      });
    }
  });

export const manifestSchema = z
  .strictObject({
    /** The manifest format's version. */
    version: z.literal(1),
    commit: z.string().regex(COMMIT_SHA, "must be a full commit SHA in lower-case hex"),
    environment: z.enum(CONTENT_SYNC_ENVIRONMENTS),
    mode: z.enum(CONTENT_SYNC_MODES),
    /** The pull request, when the sync is for one. As given by the uploader. */
    pr: z
      .number()
      .int()
      .min(1)
      .max(2 ** 31 - 1)
      .optional(),
    /** The first line of the commit message. As given by the uploader. */
    subject: subjectSchema.optional(),
    files: z.array(manifestFileSchema).max(MAX_MANIFEST_FILES),
  })
  .superRefine((manifest, context) => {
    const paths = new Set<string>();
    const slugs = new Set<string>();
    let total = 0;
    let pageTotal = 0;
    manifest.files.forEach((file, index) => {
      total += file.size;
      if (file.kind === "page") pageTotal += file.size;
      // Paths are compared ignoring case, so two files can't differ only by it.
      const pathKey = file.path.toLowerCase();
      if (paths.has(pathKey)) {
        context.addIssue({
          code: "custom",
          path: ["files", index, "path"],
          message: "is listed twice",
        });
      }
      paths.add(pathKey);
      const target = file.kind === "page" ? pageFileTarget(file.path) : undefined;
      if (target !== undefined) {
        if (slugs.has(target.slug)) {
          context.addIssue({
            code: "custom",
            path: ["files", index, "path"],
            message: "has the same file name as a page in another folder",
          });
        }
        slugs.add(target.slug);
      }
    });
    if (total > MAX_MANIFEST_TOTAL_BYTES) {
      context.addIssue({
        code: "custom",
        path: ["files"],
        message: `the files must add up to at most ${MAX_MANIFEST_TOTAL_BYTES} bytes`,
      });
    }
    if (pageTotal > MAX_MANIFEST_PAGE_BYTES) {
      context.addIssue({
        code: "custom",
        path: ["files"],
        message: `the pages must add up to at most ${MAX_MANIFEST_PAGE_BYTES} bytes`,
      });
    }
  });

export type Manifest = z.output<typeof manifestSchema>;
export type ManifestFile = Manifest["files"][number];

export type ManifestParse =
  | { readonly ok: true; readonly manifest: Manifest }
  | { readonly ok: false; readonly issues: readonly string[] };

/**
 * Reads a manifest from its JSON. The issues name the field and the rule
 * broken, never the value, so they are safe to log and store.
 */
export function parseManifest(text: string): ManifestParse {
  if (Buffer.byteLength(text, "utf8") > MAX_MANIFEST_BYTES) {
    return { ok: false, issues: [`the manifest is larger than ${MAX_MANIFEST_BYTES} bytes`] };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, issues: ["the manifest is not JSON"] };
  }
  const result = manifestSchema.safeParse(value);
  if (result.success) return { ok: true, manifest: result.data };
  return {
    ok: false,
    // A few short issues are enough to fix it, and keep what is logged small.
    issues: result.error.issues
      .slice(0, MAX_ISSUES)
      .map((issue) =>
        `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`.slice(0, 200),
      ),
  };
}
