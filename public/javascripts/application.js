// Progressive enhancement only: every page works without this script.
// The import path is ASSET_PATHS.frontendScript in src/site-map.ts.
import { initAll } from "/assets/govuk-frontend.min.js";

initAll();

// An edit form showing a record as saved: pressing Save with nothing changed
// shows the hidden "no changes" summary instead of posting. Preview, which
// has its own formaction, still posts.
for (const form of document.querySelectorAll("form[data-app-check-changes]")) {
  const fields = () => new URLSearchParams(new FormData(form)).toString();
  const initial = fields();
  form.addEventListener("submit", (event) => {
    const container = document.querySelector(".app-no-changes");
    const summary = container?.querySelector(".govuk-error-summary");
    if (!container || !summary) return;
    if (event.submitter?.hasAttribute("formaction") || fields() !== initial) return;
    event.preventDefault();
    container.hidden = false;
    if (!document.title.startsWith("Error: ")) document.title = `Error: ${document.title}`;
    summary.setAttribute("tabindex", "-1");
    summary.focus();
  });
}
