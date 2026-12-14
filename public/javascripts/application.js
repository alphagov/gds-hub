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

// The search form: a query that is too short shows the error summary and the
// message beside the box, and sends nothing. The server makes the same check,
// so search still works without this script. The message and the length come
// from the server, in the form's data attributes.
for (const form of document.querySelectorAll("form[data-app-search]")) {
  const input = form.querySelector("input[name=q]");
  const container = document.querySelector("[data-app-search-error]");
  const summary = container?.querySelector(".govuk-error-summary");
  const group = input?.closest(".govuk-form-group");
  if (!input || !container || !summary || !group) continue;
  const minLength = Number(form.dataset.appMinLength);
  const message = form.dataset.appErrorMessage ?? "";
  const messageId = `${input.id}-error`;
  const characters = (text) => [...text.trim().replace(/\s+/g, " ")].length;

  const clearError = () => {
    container.hidden = true;
    group.classList.remove("govuk-form-group--error");
    input.classList.remove("govuk-input--error");
    input.removeAttribute("aria-describedby");
    document.getElementById(messageId)?.remove();
    if (document.title.startsWith("Error: ")) document.title = document.title.slice(7);
  };

  form.addEventListener("submit", (event) => {
    if (characters(input.value) >= minLength) return;
    event.preventDefault();
    container.hidden = false;
    if (!document.getElementById(messageId)) {
      const error = document.createElement("p");
      error.id = messageId;
      error.className = "govuk-error-message";
      const hidden = document.createElement("span");
      hidden.className = "govuk-visually-hidden";
      hidden.textContent = "Error: ";
      error.append(hidden, message);
      input.before(error);
    }
    group.classList.add("govuk-form-group--error");
    input.classList.add("govuk-input--error");
    input.setAttribute("aria-describedby", messageId);
    if (!document.title.startsWith("Error: ")) document.title = `Error: ${document.title}`;
    summary.setAttribute("tabindex", "-1");
    summary.focus();
  });
  input.addEventListener("input", () => {
    if (characters(input.value) >= minLength && !container.hidden) clearError();
  });
}
