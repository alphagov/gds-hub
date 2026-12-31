# ADR-FD004: Proposed architecture for GDS Hub re-write MVP

**Status**: Proposed
**Date**: 2026-11-05  
**Authors**: Jacob Bishop-Townsend

---

## ❓ Context

GDS has officially moved off Google and, therefore, The GDS Hub (previously the EE Hub) no longer has a functioning content management system outside of pull requests.
**Google accounts can still be logged in to, but content management via a Google Sheet is no longer possible.**
As the amount of content increased, the build speed and ease of maintenance decreased. The current implementation of the GDS Hub takes ~20 minutes to build in a CI/CD pipeline and isn't fit for purpose any longer.

Because of this, the EE team has decided to re-write and modernise the Hub to ensure it is fit-for-purpose long term.

## 🧩 Decision

- We will implement a new system using the below stack
- This will positively impact how the GDS Hub is interacted with for content editors, viewers will not see substantial changes as part of the MVP.
- This will lay a solid foundation for future enhancements that will improve user experience
- Chosen option: `Node.js, Express.js and Nunjucks` over `Next.js` and `Ruby on Rails`

### Web Application

- Runtime: Node.js
- Language: TypeScript
- Backend framework: Express.js
- Frontend: [GOV.UK Design System using Nunjucks](https://frontend.design-system.service.gov.uk/use-nunjucks/)
- ORM: [Drizzle](https://orm.drizzle.team/docs/get-started)

### Cloud Services

- DNS: Route 53
- CDN: CloudFront, caching static assets (`/assets/*`) only. Every page goes to the app uncached, so sign-in is checked on every request
- Protection: WAF
- Database: PostgreSQL on RDS
- Hosting: [ECS Express Mode](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/express-service-overview.html)
- Uptime monitoring: [Cloudfront alarms](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/receiving-notifications.html) and [Route 53 Health Checks](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/health-checks-creating-values.html#health-checks-creating-values-endpoint)
- Environment Secret Store: AWS Secrets Manager
- Authentication: the app signs people in with Google itself (OpenID Connect, authorisation code flow with PKCE) and sets its own signed session cookie. Everyone signs in to read the Hub, as well as to edit it. A later phase moves sign-in to an identity provider (DSIT Entra tenant preferred, AWS Cognito as backup) through the same provider interface
- Roles: three roles (`viewer`, `editor`, `admin`) are stored in a `users` table in PostgreSQL, keyed on email address, with no credentials. They are enforced: `/edit/*` needs `editor` and `/admin/*` needs `admin`, and someone with no row is a `viewer`. Admins manage people at `/admin/members`

### Automated Testing

- Vitest for unit testing
- Playwright for end-to-end

### IaC

- Terraform

### Content sync (added 2026-12-17)

- Long-form pages come from the private `gds-hub-content` repository. Its workflows only upload to S3 (OIDC, put-only role). An S3 event starts a Lambda outside the VPC. The Lambda calls `POST /internal/content-sync` on the Express URL with its own header and a KMS-signed token, and the Hub writes the changes through its audited repositories. The regional WAF accepts the header only on that endpoint, and CloudFront blocks `/internal/*`.
- The new AWS resources are in the private infrastructure repository, applied through its reviewed workflows, so the deploy role stays narrow. This repository only changes its WAF and CloudFront modules. See Phase 16 in `docs/build-plan.md`.
- Images (DX-395) are copied by the sync to a private assets bucket and served by the Hub itself at `/content-assets/*`, behind the same sign-in as every page. CloudFront does not forward to the bucket: it can't check the `HUB_SESSION` cookie (sign-in is in the app), so a CloudFront route to the bucket would let anyone on the IP allow-list fetch an image without signing in. The cost is that images pass through the app, which suits an internal site with little traffic. Images are never cached by CloudFront, so nothing needs invalidating for them.
- The sync copies images from the upload bucket to the assets bucket, rather than the content repository's pipeline writing to the assets bucket directly. The pipeline only uploads: it writes every file to the upload bucket by SHA-256 (`objects/<sha256>`) and sends a signed manifest. The app is the one that decides what gets published, for three reasons:
  - Checking comes before publishing. The app checks each image's size, SHA-256 and first bytes against its extension, and copies images only once the whole run is known to be good. A refused run copies nothing, so an unchecked image, or one from a run that was never accepted, is never served.
  - The layouts differ. The upload bucket is keyed by hash, and pages link to readable paths (`/content-assets/<section>/...`). The sync is where the manifest maps one to the other.
  - The two buckets are trusted differently. The pipeline can write only to the upload bucket, and only the app writes to the assets bucket, which is the one people are shown. Unvalidated content can't reach it.
  - The cost: the app's task role needs `s3:PutObject` on the assets bucket (it is otherwise read-only on S3), and each image is stored twice. It is granted in the private infrastructure repository, with the sync's other resources. A failed run after the copy leaves images that nothing links to yet; deleting unused images is in the backlog.
- Every page and redirect change the sync makes is audited as `system:content_sync`. Its run records (`content_sync_runs`) and used token IDs (`content_sync_seen_jtis`) are operational records, written without `audit_log` rows, like the migration run records.

## Viewer Flow

```mermaid
flowchart TD
    A[User navigates to page] --> B{WAF: Is the request for a recognised IP address?};
    B -- No --> C[Deny the request];
    B -- Yes --> D{CloudFront: Is it a static asset under /assets?};
    D -- Yes, and cached --> E[Return the cached asset];
    D -- No --> F[Send the request to the load balancer, uncached];
    F --> G{Express server: Is there a valid session cookie?};
    G -- No --> H[User signs in with Google and the app sets its session cookie]
    H --> G
    G -- Yes --> I[Request data from PostgreSQL];
    I --> J[Server returns the generated page through CloudFront, which doesn't keep it]

```

## Editor Flow

**Editors and admins can edit, by their role in the `users` table. Saves publish straight away. Long-form pages are not edited in the Hub: they come from the content sync.**

```mermaid
flowchart TD
    A[User navigates to a page] --> B[User clicks edit]
    B --> R{Does the user have the editor or admin role?}
    R -- No --> X[Permission denied]
    R -- Yes --> C[User directed to edit uri with form open with fields relevant to object type]
    C -- User edits values in form --> D{Preview or save the change?}
    D -- Preview --> E[Server returns the page with updated data and preview mode banner]
    D -- Save --> I[DB is updated with new information and an audit entry, and the change shows straight away because pages aren't cached]
    E --> F{Is the user happy with the change?}
    F -- No --> G[User can edit again]
    F -- Yes --> H[User saves the change from the preview mode]
    G --> C
    H --> I
```

## ✅ Status & Acceptance Criteria

### ADR Status gates

- The decision is considered accepted when:
  - [ ] Approved by Engineering Enablement lead technologists
  - [ ] ADR is merged into engineering enablement decision log

### Implementation AC

- This technical decision must consider:
  - [ ] There must be a pre-prod and prod environment
  - [ ] We must use a database instead of content committed to GitHub - this will allow us to keep the repo public and work in the open
  - [ ] Content must be simple to perform CRUD operations on
  - [ ] Content changes must contain an audit log

## 🔍 Alternatives Considered

| Option        | Pros                                                                       | Cons                                                             |
| ------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Next.js       | very fast full stack set up, team familiarity with TypeScript              | No official GOV.UK design system support                         |
| Ruby on Rails | very fast full stack set up, pre-existing prototype, published GOV.UK gems | Team's complete unfamiliarity with RoR will delay rapid delivery |
| Do Nothing    | No effort required                                                         | Long term use of the Hub in jeopardy                             |

## 🧠 Decision Drivers

Key factors influencing this decision:

- GOV.UK Design system already ships with full Nunjucks support ensuring accessibility standards are met
- DevEx team developers all have experience with TS/JS
- Drizzle abstracts away many standard SQL procedures and ensures typing can be leveraged for DB schemas
- Express is lightweight and handles requests and routing easily
- PostgreSQL can use Full Text Search to make search functionality easy and can be updated to include vectorised data if we choose to include AI search/chat functionality
- Signing in within the app, behind one provider interface, keeps the Hub independent of the current Hub's infrastructure, and lets the routes, sessions, roles and audit stay the same when sign-in moves to an identity provider
  - SSO via ICS Entra tenant is the preferred option for auth in future phases, but if contact with ICS proves difficult a Cognito user pool managed in the environment is a good alternative that we can control.

## 📈 Consequences

Short- and long-term effects:

- Positive outcomes:
  - Improved reliability/performance
  - Easier content updates
  - Easier maintainability for DevEx team
- Risks:
  - Delivery time-scales to MVP are tight for an entire re-write
  - Changes from current, statically built pages deployed to s3 and served via cloudfront to a running server increase vulnerability footprint

## 📝 Change Log

| Date       | Author                | Change Summary                                                                                  |
| ---------- | --------------------- | ----------------------------------------------------------------------------------------------- |
| 2026-11-05 | Jacob Bishop-Townsend | Created initial ADR                                                                             |
| 2026-12-09 | GDS Hub team          | Added the `users` table and the viewer, editor and admin roles, stored but not enforced         |
| 2026-12-17 | GDS Hub team          | Added the content sync from `gds-hub-content`                                                   |
| 2026-12-31 | GDS Hub team          | Sign-in is in the app with Google, roles are enforced, and CloudFront caches static assets only |

---
