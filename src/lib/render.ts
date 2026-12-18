import type { Response } from "express";
import nunjucks from "nunjucks";
import { TEST_MODE_WARNING } from "../editing/test-mode.js";
import { GOVUK_FRONTEND_DIST, VIEWS_DIR } from "../paths.js";
import { TOO_SHORT_MESSAGE } from "../presenters/search.js";
import { MIN_QUERY_LENGTH } from "../services/search/search-service.js";
import {
  ASSET_PATHS,
  documentTitle,
  HOME_PATH,
  SECTIONS,
  SERVICE_NAME,
  type SectionKey,
} from "../site-map.js";
import type { ContentsViewModel, ViewName, Views } from "../view-models.js";
import { serviceNavigation, type NavigationItem } from "./navigation.js";

/** Per-request data the layouts need, built in TypeScript rather than in templates. */
export interface LayoutModel {
  readonly cspNonce: string;
  readonly navigation: readonly NavigationItem[];
  /** Shown above the content of every editing page (and its error pages) while the editor is unverified. */
  readonly editNotice?: string;
}

export interface Renderer {
  /** Renders a template with its view model. Rejects if the template fails. */
  renderToString<T extends ViewName>(
    template: T,
    page: Views[T],
    layout: LayoutModel,
  ): Promise<string>;
  /** Renders a template and sends it as the HTML response. Rejects if the template fails. */
  render<T extends ViewName>(
    res: Response,
    template: T,
    page: Views[T],
    status?: number,
  ): Promise<void>;
}

export interface RendererOptions {
  /**
   * Builds the left-hand contents for a page that belongs to a section but
   * has none of its own. Leave it out and those pages have no contents.
   */
  readonly contents?: (
    section: SectionKey,
    requestPath: string,
  ) => Promise<ContentsViewModel | undefined>;
  /** Re-read templates on every render. For local development. */
  readonly noCache?: boolean;
  /** Folders searched before the app's own views. For test-only templates. */
  readonly extraViewPaths?: readonly string[];
}

export function createRenderer(options: RendererOptions = {}): Renderer {
  const loader = new nunjucks.FileSystemLoader(
    [...(options.extraViewPaths ?? []), VIEWS_DIR, GOVUK_FRONTEND_DIST],
    {
      noCache: options.noCache ?? false,
    },
  );
  const env = new nunjucks.Environment(loader, { autoescape: true });

  function renderToString<T extends ViewName>(
    template: T,
    page: Views[T],
    layout: LayoutModel,
  ): Promise<string> {
    const context = {
      // Read directly by govuk/template.njk.
      cspNonce: layout.cspNonce,
      assetPath: ASSET_PATHS.assets,
      // Read by our layouts.
      layout: {
        serviceName: SERVICE_NAME,
        homePath: HOME_PATH,
        search: {
          path: SECTIONS.search.path,
          minLength: MIN_QUERY_LENGTH,
          tooShortMessage: TOO_SHORT_MESSAGE,
        },
        documentTitle: documentTitle(page.title, page.hasError === true),
        navigation: layout.navigation,
        editNotice: layout.editNotice,
        assets: ASSET_PATHS,
      },
      page,
    };
    return new Promise((resolve, reject) => {
      env.render(template, context, (err, html) => {
        if (err) reject(err);
        else resolve(html ?? "");
      });
    });
  }

  async function render<T extends ViewName>(
    res: Response,
    template: T,
    page: Views[T],
    status = 200,
  ): Promise<void> {
    const contents =
      page.contents === undefined && page.section !== undefined && options.contents !== undefined
        ? await options.contents(page.section, res.req.path)
        : undefined;
    const html = await renderToString(
      template,
      contents === undefined ? page : { ...page, contents },
      {
        cspNonce: res.locals.cspNonce,
        navigation: serviceNavigation(res.req.path, page.section),
        ...(res.locals.editor?.verified === false ? { editNotice: TEST_MODE_WARNING } : {}),
      },
    );
    res.status(status).type("html").send(html);
  }

  return { renderToString, render };
}
