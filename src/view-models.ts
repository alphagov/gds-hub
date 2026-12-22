/**
 * View models: the only data templates receive (as `page`). Every template is
 * listed in `Views`, so `render` checks at compile time that a template gets
 * the right model. They're built in src/presenters, so templates only loop
 * and test conditions.
 */

import type { SafeHtml } from "./lib/markdown.js";
import type { SectionKey } from "./site-map.js";

export interface Breadcrumb {
  readonly text: string;
  readonly href: string;
}

export interface LinkItem {
  readonly text: string;
  readonly href: string;
  readonly description?: string;
}

/** One link in the left-hand contents. */
export interface ContentsItem {
  readonly text: string;
  readonly href: string;
  /** The page is this item's page: sets aria-current="page". */
  readonly current: boolean;
}

export interface ContentsGroup {
  /** The group's heading, or null when the section's items aren't grouped. */
  readonly name: string | null;
  readonly items: readonly ContentsItem[];
}

/**
 * One section in the left-hand contents. Only the section the page belongs to
 * has groups, so it is the one that is open; the others are a link.
 */
export interface ContentsSection {
  readonly name: string;
  readonly href: string;
  /** The page is this section's own page: sets aria-current="page". */
  readonly current: boolean;
  /** The page belongs to this section, so its groups are listed. */
  readonly open: boolean;
  readonly groups: readonly ContentsGroup[];
}

/** The left-hand contents: the site's sections, with the current section's pages listed. */
export interface ContentsViewModel {
  /** The navigation's accessible name, and the toggle's text on small screens. */
  readonly label: string;
  readonly sections: readonly ContentsSection[];
}

/** Fields every page has. Read by layouts/base.njk. */
export interface PageViewModel {
  /** The h1 and the first part of the document title. */
  readonly title: string;
  readonly breadcrumbs?: readonly Breadcrumb[];
  /**
   * The service navigation section to mark as active. Only needed when the
   * page's address isn't under the section's own path, such as an instance
   * page, which belongs to Tools.
   */
  readonly section?: SectionKey;
  /** Shown down the left of the page. Error pages have none. */
  readonly contents?: ContentsViewModel;
  /** The page ends with an error summary: its document title starts with "Error: ". */
  readonly hasError?: boolean;
  /** Fills the search box at the top of the page, and shows a problem with it. Only the search page sets it. */
  readonly search?: { readonly query: string; readonly error: string | null };
  /**
   * Set when the page is an editor's preview, not a saved record. The page
   * then shows the preview banner and asks search engines not to index it.
   */
  readonly preview?: PreviewViewModel;
  /** When the record on the page last changed, and who changed it. Only on read pages for one record. */
  readonly lastEdited?: LastEditedViewModel | null;
  /** Each recorded change to the record on the page, newest first. Only on read pages for one record. */
  readonly changeHistory?: ChangeHistoryViewModel | null;
}

/** What the preview banner needs: the signed payload and where each button posts. */
export interface PreviewViewModel {
  readonly text: string;
  /** Signed values, sent back by both buttons. */
  readonly token: string;
  readonly save: { readonly text: string; readonly action: string };
  readonly edit: { readonly text: string; readonly action: string };
}

/** Read by layouts/listing.njk. */
export interface ListingViewModel extends PageViewModel {
  readonly items: readonly LinkItem[];
}

/** A run of a search result's snippet, with the words that matched marked. */
export interface SnippetPart {
  readonly text: string;
  readonly match: boolean;
}

export interface SearchResultViewModel {
  readonly title: string;
  /** The title as plain text parts, with the words that matched marked. */
  readonly titleParts: readonly SnippetPart[];
  readonly href: string;
  /** What the result is, such as "Tool" or "Policy". */
  readonly kindLabel: string;
  /** Plain text parts: the template wraps matches in <mark>, so nothing here is HTML. */
  readonly snippet: readonly SnippetPart[];
}

/** One item for govukPagination. */
export interface PaginationItemViewModel {
  readonly number?: number;
  readonly href?: string;
  readonly current?: boolean;
  readonly ellipsis?: boolean;
}

export interface PaginationViewModel {
  readonly items: readonly PaginationItemViewModel[];
  readonly previous?: { readonly href: string };
  readonly next?: { readonly href: string };
}

/** Read by pages/search.njk. The search box itself is in the layout, filled in from `search`. */
export interface SearchViewModel extends PageViewModel {
  /** Set when there was a search: how many results there were, in words. Null when nothing was searched. */
  readonly summary: string | null;
  readonly results: readonly SearchResultViewModel[];
  readonly pagination: PaginationViewModel | null;
  /** What to try when a search finds nothing. */
  readonly noResultsAdvice: readonly string[];
  /** The filters, shown on the search page whatever was searched for. */
  readonly filters: SearchFiltersViewModel;
}

/** The filter form: one select for each filter, sent with the words searched for. */
export interface SearchFiltersViewModel {
  readonly action: string;
  /** The words searched for, sent again with the chosen values. */
  readonly query: string;
  readonly fields: readonly {
    readonly id: string;
    /** The address parameter the select sends. */
    readonly name: string;
    readonly label: string;
    /** The parameters for govukSelect. */
    readonly items: readonly {
      readonly value: string;
      readonly text: string;
      readonly selected: boolean;
    }[];
  }[];
}

/** Read by layouts/catalogue.njk. */
export interface CataloguePageViewModel extends PageViewModel {
  /** Shown above the h1, for example the tool an instance belongs to. */
  readonly caption: string | null;
}

/** The parameters for govukTag. */
export interface TagViewModel {
  readonly text: string;
  readonly classes?: string;
}

/** A plain-text row for govukSummaryList. Rows with links or tags are written in the template. */
export interface SummaryRow {
  readonly key: { readonly text: string };
  readonly value: { readonly text: string };
}

export interface CapabilityGroupViewModel {
  readonly name: string;
  /** Each capability, with its description. */
  readonly capabilities: readonly LinkItem[];
}

export interface HomeViewModel extends PageViewModel {
  readonly groups: readonly CapabilityGroupViewModel[];
}

export interface CapabilitiesViewModel extends PageViewModel {
  readonly description: string;
  readonly groups: readonly CapabilityGroupViewModel[];
}

/** A product, team or service, and the instance it gets a capability through. */
export interface ProvisionViewModel {
  readonly productTeamService: LinkItem;
  readonly instance: LinkItem;
}

export interface CapabilityViewModel extends CataloguePageViewModel {
  readonly description: readonly string[];
  /** Shown under "Plans". */
  readonly plans: readonly string[];
  readonly tools: readonly LinkItem[];
  readonly provisions: readonly ProvisionViewModel[];
}

/** One govukDetails in an instance's access information. */
export interface AccessDetailViewModel {
  readonly summary: string;
  readonly paragraphs: readonly string[];
}

/** How to get access to one instance. Read by partials/instance-access.njk. */
export interface InstanceAccessViewModel {
  /** A link to the instance's own page. Null for a placeholder, or on the instance's own page. */
  readonly heading: LinkItem | null;
  readonly description: readonly string[];
  readonly website: LinkItem | null;
  readonly migrationStatus: TagViewModel;
  readonly notInUse: TagViewModel | null;
  /** Getting access, authentication, user provisioning and escalation contact, if recorded. */
  readonly details: readonly AccessDetailViewModel[];
}

export interface ContractViewModel {
  readonly title: string;
  readonly rows: readonly SummaryRow[];
}

export interface ToolsViewModel extends ListingViewModel {
  readonly description: string;
}

export interface ToolViewModel extends CataloguePageViewModel {
  readonly description: readonly string[];
  readonly vendor: LinkItem | null;
  /** The suppliers' names, or null if there are none. */
  readonly suppliers: string | null;
  readonly capabilities: readonly LinkItem[];
  readonly instances: readonly InstanceAccessViewModel[];
  /** Each with its business units as the description. */
  readonly productTeamServices: readonly LinkItem[];
  readonly contracts: readonly ContractViewModel[];
}

/** A capability an instance provides, and who it is provided to. */
export interface ProvidedCapabilityViewModel {
  readonly capability: LinkItem;
  readonly productTeamService: LinkItem;
}

export interface InstanceViewModel extends CataloguePageViewModel {
  readonly tool: LinkItem;
  readonly access: InstanceAccessViewModel;
  readonly rows: readonly SummaryRow[];
  readonly extraAttributes: readonly SummaryRow[];
  readonly contract: ContractViewModel | null;
  readonly productTeamServices: readonly LinkItem[];
  readonly capabilities: readonly ProvidedCapabilityViewModel[];
}

export interface VendorViewModel extends CataloguePageViewModel {
  readonly description: readonly string[];
  readonly website: LinkItem | null;
  readonly rows: readonly SummaryRow[];
  readonly tools: readonly LinkItem[];
}

/** A business unit (or "not in a business unit") and its products, teams and services. */
export interface ServiceGroupViewModel {
  readonly heading: string;
  /** The business unit's page, or null for the group of those not in a unit. */
  readonly href: string | null;
  readonly items: readonly LinkItem[];
}

export interface ServicesViewModel extends PageViewModel {
  readonly description: string;
  readonly groups: readonly ServiceGroupViewModel[];
}

/** A capability provided to a product, team or service, and the instance that provides it. */
export interface ProvidedThroughViewModel {
  readonly capability: LinkItem;
  readonly instance: LinkItem;
}

export interface ProductTeamServiceViewModel extends CataloguePageViewModel {
  /** What it does, shown as the lead paragraph. */
  readonly purpose: string | null;
  readonly businessUnits: readonly LinkItem[];
  readonly website: LinkItem | null;
  readonly slackChannel: LinkItem | null;
  readonly email: LinkItem | null;
  readonly githubOrganisations: readonly LinkItem[];
  readonly rows: readonly SummaryRow[];
  readonly instances: readonly LinkItem[];
  readonly capabilities: readonly ProvidedThroughViewModel[];
  /** The team's service guides. */
  readonly guidance: readonly LinkItem[];
}

export interface BusinessUnitViewModel extends CataloguePageViewModel {
  readonly description: readonly string[];
  readonly parent: LinkItem | null;
  readonly website: LinkItem | null;
  readonly rows: readonly SummaryRow[];
  readonly children: readonly LinkItem[];
  readonly productTeamServices: readonly LinkItem[];
}

export interface SectionViewModel extends ListingViewModel {
  readonly description: string;
}

/** One page in a policies or guidance listing. */
export interface ContentListItem {
  readonly text: string;
  readonly href: string;
  readonly summary: string | null;
  /** Formatted, or "Not recorded". */
  readonly lastReviewed: string;
}

export interface ContentListingViewModel extends PageViewModel {
  readonly description: string;
  readonly items: readonly ContentListItem[];
  /** Shown when there are no items. */
  readonly emptyText: string;
}

/** An owner or contact: text, linked when href is set. */
export interface ContentLabel {
  readonly text: string;
  readonly href: string | null;
}

/** A policy, guidance page or service guide. */
export interface ContentPageViewModel extends PageViewModel {
  /** Shown as the lead paragraph. */
  readonly summary: string | null;
  readonly owner: ContentLabel | null;
  readonly contact: ContentLabel | null;
  /** Formatted, or "Not recorded". */
  readonly lastReviewed: string;
  /** The accessible name of the list of sections, which can't be the left-hand "Contents". */
  readonly onThisPageLabel: string;
  /** Links to the body's h2 headings. */
  readonly onThisPage: readonly LinkItem[];
  /** The sanitised body, from src/lib/markdown.ts. */
  readonly bodyHtml: SafeHtml;
}

/** The kinds of record, each with a link and a line saying what it holds. */
export interface EditIndexViewModel extends ListingViewModel {
  readonly description: string;
  /** The link to manage who can edit. Only for admins. */
  readonly manageMembers: LinkItem | null;
  /** Where the sign-out form posts, when the app signs people in. */
  readonly signOutAction: string | null;
}

/** A kind of record's list, with a link to add one. */
export interface EditListViewModel extends PageViewModel {
  /** The result of the last change, such as "The vendor was deleted", if there was one. */
  readonly success: string | null;
  readonly add: LinkItem;
  readonly items: readonly LinkItem[];
  readonly emptyText: string;
}

/** One problem in an error summary. Without an href it isn't about a single field. */
export interface ErrorSummaryItem {
  readonly text: string;
  readonly href?: string;
}

/**
 * One form field: the GOV.UK Frontend component to use and its parameters,
 * which the presenter has already filled in (label, hint, value, error).
 */
export interface EditFieldViewModel {
  readonly component: "input" | "textarea" | "select" | "checkboxes";
  readonly params: Readonly<Record<string, unknown>>;
}

/** The form for adding a record or changing one. */
export interface EditFormViewModel extends CataloguePageViewModel {
  readonly success: string | null;
  readonly errors: readonly ErrorSummaryItem[];
  /** Where the form posts to. */
  readonly action: string;
  /** When the record was last changed (ISO 8601), sent back so a clash is noticed. Null for a new record. */
  readonly updatedAt: string | null;
  /** The slug of a record that exists, shown as text because it can't be changed. */
  readonly slug: SummaryRow | null;
  readonly fields: readonly EditFieldViewModel[];
  /** The optional summary of the change, kept in the audit log rather than on the record. */
  readonly changeSummary: EditFieldViewModel;
  readonly cancel: LinkItem;
  /** After a clash with someone else's change: where to see the latest version. */
  readonly latest: LinkItem | null;
  /** The link to delete the record. Null for a new one. */
  readonly delete: LinkItem | null;
  /** Where the Preview button posts to. */
  readonly previewAction: string;
  /**
   * Shown by the page's script, without posting, if Save is pressed with
   * nothing changed. Only set when the form shows the record as saved.
   */
  readonly noChanges: string | null;
}

/** Shown when a preview can't be used, with a way back to the form. */
export interface EditProblemViewModel extends PageViewModel {
  readonly errors: readonly ErrorSummaryItem[];
  readonly back: LinkItem;
}

/** The page that asks for confirmation before a record is deleted. */
export interface EditDeleteViewModel extends CataloguePageViewModel {
  readonly errors: readonly ErrorSummaryItem[];
  readonly action: string;
  /** When the record was last changed (ISO 8601), sent back so a delete of a newer version is refused. */
  readonly updatedAt: string;
  readonly cancel: LinkItem;
}

/** One person on the members page. */
export interface MemberRowViewModel {
  readonly email: string;
  /** Their name, or "Not recorded". */
  readonly name: string;
  readonly role: string;
  /** True for the admin looking at the page. */
  readonly isYou: boolean;
  readonly changeRole: LinkItem;
  readonly remove: LinkItem;
}

/** The members page: everyone who can edit or manage the Hub, and a form to add someone. */
export interface MembersViewModel extends PageViewModel {
  readonly description: string;
  readonly success: string | null;
  readonly errors: readonly ErrorSummaryItem[];
  readonly members: readonly MemberRowViewModel[];
  readonly emptyText: string;
  /** Where the form to add someone posts to. */
  readonly action: string;
  /** Parameters for govukInput. */
  readonly email: Readonly<Record<string, unknown>>;
  readonly name: Readonly<Record<string, unknown>>;
  /** Parameters for govukRadios. */
  readonly role: Readonly<Record<string, unknown>>;
  /** Null when the app has no audit log to show. */
  readonly auditLog: LinkItem | null;
}

/** One row of the audit log: a change to a record. */
export interface AuditRowViewModel {
  readonly when: string;
  /** The type of record and its name, for example "Tool: Slack". */
  readonly record: string;
  /** "Created", "Changed" or "Deleted". */
  readonly action: string;
  readonly by: string;
  readonly link: LinkItem;
}

/** Every change to any record, newest first. */
export interface AuditLogViewModel extends PageViewModel {
  readonly rows: readonly AuditRowViewModel[];
  readonly emptyText: string;
  readonly pagination: PaginationViewModel | null;
}

/** One change, and each field's value before and after it. */
export interface AuditEntryViewModel extends CataloguePageViewModel {
  readonly summary: readonly SummaryRow[];
  /** Field name, value before and value after, as plain text. */
  readonly fields: readonly (readonly [string, string, string])[];
  readonly back: LinkItem;
}

/** The page for changing one person's role. */
export interface ChangeRoleViewModel extends CataloguePageViewModel {
  readonly errors: readonly ErrorSummaryItem[];
  readonly action: string;
  /** Parameters for govukRadios. */
  readonly role: Readonly<Record<string, unknown>>;
  readonly cancel: LinkItem;
}

/** The page that asks for confirmation before someone is removed. */
export interface RemoveMemberViewModel extends CataloguePageViewModel {
  readonly errors: readonly ErrorSummaryItem[];
  readonly action: string;
  readonly cancel: LinkItem;
}

/** When a record last changed, for the read pages. */
export interface LastEditedViewModel {
  /** For example "Last edited by Jane Smith on 9 December 2026". */
  readonly text: string;
}

export interface TableCell {
  readonly text: string;
}

/** The change history at the foot of a record's read page. */
export interface ChangeHistoryViewModel {
  readonly changes: readonly {
    /** For example "Updated by Jane Smith on 9 December 2026 at 3:30pm". */
    readonly heading: string;
    /** Field, before and after, for each field an update changed. Empty for other changes. */
    readonly rows: readonly (readonly [TableCell, TableCell, TableCell])[];
  }[];
}

export interface ErrorViewModel extends PageViewModel {
  /** Shown on the 500 page so users can quote it. */
  readonly requestId?: string;
  /** On the 403 page: the person is signed in, and should ask a Hub admin for access. */
  readonly askAnAdmin?: boolean;
  /** On the 403 page for a signed-in person, when the app signs people in: where the sign-out form posts. */
  readonly signOutAction?: string;
  /** On the 401 page, when the app can sign people in: where to sign in and come back. */
  readonly signInHref?: string;
}

export interface SignedOutViewModel extends PageViewModel {
  readonly signInHref: string;
}

export interface Views {
  "pages/home.njk": HomeViewModel;
  "pages/capabilities.njk": CapabilitiesViewModel;
  "pages/capability.njk": CapabilityViewModel;
  "pages/tools.njk": ToolsViewModel;
  "pages/tool.njk": ToolViewModel;
  "pages/instance.njk": InstanceViewModel;
  "pages/vendor.njk": VendorViewModel;
  "pages/services.njk": ServicesViewModel;
  "pages/product-team-service.njk": ProductTeamServiceViewModel;
  "pages/business-unit.njk": BusinessUnitViewModel;
  "pages/section.njk": SectionViewModel;
  "pages/search.njk": SearchViewModel;
  "pages/content-listing.njk": ContentListingViewModel;
  "pages/content-page.njk": ContentPageViewModel;
  "edit/index.njk": EditIndexViewModel;
  "edit/list.njk": EditListViewModel;
  "edit/form.njk": EditFormViewModel;
  "edit/delete.njk": EditDeleteViewModel;
  "edit/problem.njk": EditProblemViewModel;
  "admin/members.njk": MembersViewModel;
  "admin/change-role.njk": ChangeRoleViewModel;
  "admin/remove.njk": RemoveMemberViewModel;
  "pages/signed-out.njk": SignedOutViewModel;
  "admin/audit-log.njk": AuditLogViewModel;
  "admin/audit-entry.njk": AuditEntryViewModel;
  "errors/401.njk": ErrorViewModel;
  "errors/403.njk": ErrorViewModel;
  "errors/404.njk": ErrorViewModel;
  "errors/500.njk": ErrorViewModel;
}

export type ViewName = keyof Views;
