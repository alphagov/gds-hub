# Content sync: from pull request to the Hub

How a page in the private `gds-hub-content` repository reaches the Hub, as designed in `content-repo-plan.md` (option 7 in `options.md`): the content repository uploads to S3, a Lambda calls an endpoint on the Hub app, and the app writes to the database. Placeholders only. The Hub's side, from the token check onwards, is built in this repository and switched off in development. The content repository, the Lambda and the AWS resources in `gds-hub-infra` aren't built yet.

## Development: a pull request

```mermaid
sequenceDiagram
    autonumber
    actor Author as Content author
    participant Repo as gds-hub-content (GitHub)
    participant Check as check.yml
    participant DevWf as sync-development.yml
    participant STS as AWS STS (development account)
    participant S3 as Upload bucket (development)
    participant Lambda as Sync Lambda (outside the VPC)
    participant KMS as KMS signing key
    participant WAF as Regional WAF (Express URL)
    participant App as Hub app /internal/content-sync
    participant DB as Hub database (development)
    participant Assets as Assets bucket
    actor Reader as Reader on development

    Author->>Repo: Open or update a pull request (.md files and images)
    par Check
        Repo->>Check: Run the check (read-only, no AWS access)
        Check-->>Repo: Pass or fail: front matter, folders, slugs, HTML, images, alt text
    and Sync to development
        Repo->>DevWf: Run in the content-development environment
        DevWf->>DevWf: Check every page, work out each file's SHA-256
        DevWf->>STS: Swap GitHub's OIDC token for the development upload role
        STS-->>DevWf: Credentials that can only put new objects
        DevWf->>S3: Put objects/HASH for each new or changed file (skips ones already there)
        DevWf->>S3: Put manifests/development/COMMIT.json last (every file, mode apply)
    end
    S3->>Lambda: S3 event for the new manifest
    Lambda->>Lambda: Check the manifest against its schema: hashes, paths, folders, counts, sizes, mode
    Lambda->>KMS: Sign a 5-minute token for this manifest (only the Lambda's role can sign)
    KMS-->>Lambda: Signed token
    Lambda->>WAF: HTTPS POST /internal/content-sync with the sync header and the token
    WAF->>WAF: Sync header accepted on this path only. Any other /internal request is refused
    WAF->>App: Forward the request
    App->>App: Verify the token: fixed algorithm and key, signature, iss, aud, exp, single-use jti
    App->>App: Check the mode is allowed here and the run is newer than the last one applied
    App-->>Lambda: 202 Accepted, no-store (job recorded in content_sync_runs)
    App->>S3: Read the manifest and only the changed objects, check each SHA-256 (capped files and bytes)
    App->>App: Validate pages and images, plan adds, changes, moves and removals
    App->>Assets: Copy accepted images to images/SECTION/NAME.EXT, after checking their bytes
    App->>DB: One transaction through repos.pages and redirects, an audit_log row per real change
    Reader->>App: Open the page and its images on development (signed in; images served by the app with nosniff and a sandbox CSP)
    App->>Assets: Read the image
```

## Production: a merge to main

```mermaid
sequenceDiagram
    autonumber
    actor Reviewer as Section owner
    participant Repo as gds-hub-content (GitHub)
    participant ProdWf as sync-production.yml
    participant STS as AWS STS (production account)
    participant S3 as Upload bucket (production)
    participant Lambda as Sync Lambda (production)
    participant WAF as Regional WAF (production)
    participant App as Hub app (production)
    participant DB as Hub database (production)
    actor Reader

    Reviewer->>Repo: Approve the pull request (CODEOWNERS), check passed
    Reviewer->>Repo: Merge to main
    Repo->>ProdWf: Run in the content-production environment (main only, no approval step)
    ProdWf->>ProdWf: Check every page, and stop unless this commit is still the tip of main
    ProdWf->>STS: OIDC token, trusted only for content-production on main
    STS-->>ProdWf: Production upload role
    ProdWf->>S3: Put new or changed objects, then manifests/production/COMMIT.json
    S3->>Lambda: S3 event for the manifest
    Lambda->>WAF: Sync header and signed token, as on development
    WAF->>App: Forward (this path only)
    App->>App: Verify the token. Production accepts apply only, newer runs only, with the removal limit
    App-->>Lambda: 202 Accepted
    App->>DB: One audited transaction, all or nothing
    Reader->>App: Open the page (through CloudFront, the WAF allow-list and Google sign-in)
    App->>DB: Read the page
    App-->>Reader: Sanitised markdown, breadcrumbs from the page type, images, "Last edited on DATE"
```

## The weekly reset of development

```mermaid
sequenceDiagram
    participant Cron as sync-development.yml (weekly schedule)
    participant S3 as Upload bucket (development)
    participant Lambda as Sync Lambda (development)
    participant App as Hub app (development)
    participant DB as Hub database (development)

    Cron->>Cron: Check out main and check every page
    Cron->>S3: Put any missing objects, then a manifest with mode reset
    S3->>Lambda: S3 event
    Lambda->>App: Sync header and signed token, through the regional WAF
    App->>App: Reset is accepted on development only
    App->>DB: Make synced pages match main exactly: remove or put back pages from unmerged pull requests, each change audited
    Note over App,DB: Only pages from the content repository are touched, never tools, services or other data
```

## Who reaches what

```mermaid
flowchart LR
    subgraph GitHub["GitHub (private content repo)"]
        PR["Pull request"] --> CHK["check.yml<br/>read-only, no AWS access"]
        PR --> DEV["sync-development.yml<br/>pull requests, by hand, weekly"]
        MERGE["Merge to main"] --> PROD["sync-production.yml"]
    end

    subgraph DevAcct["Development account"]
        DSTS["STS<br/>trusts content-development only"]
        DS3[("Upload bucket<br/>put new objects only")]
        DL["Sync Lambda<br/>outside the VPC"]
        DWAF["Regional WAF<br/>sync header on the sync path only"]
        DAPP["Hub app<br/>/internal/content-sync"]
        DAS[("Assets bucket<br/>private")]
        DCF["CloudFront<br/>blocks /internal/*"]
        DDB[("PostgreSQL<br/>pages, redirects, audit_log")]
    end

    subgraph ProdAcct["Production account"]
        PSTS["STS<br/>trusts content-production on main only"]
        PS3[("Upload bucket<br/>put new objects only")]
        PL["Sync Lambda<br/>outside the VPC"]
        PWAF["Regional WAF<br/>sync header on the sync path only"]
        PAPP["Hub app<br/>/internal/content-sync"]
        PAS[("Assets bucket<br/>private")]
        PCF["CloudFront<br/>blocks /internal/*"]
        PDB[("PostgreSQL<br/>pages, redirects, audit_log")]
    end

    DEV -- "OIDC" --> DSTS
    DEV -- "upload" --> DS3
    DS3 -- "S3 event" --> DL
    DL -- "HTTPS: sync header + KMS-signed token" --> DWAF --> DAPP
    DAPP -- "read changed files" --> DS3
    DAPP -- "one audited transaction" --> DDB
    DAPP -- "copy images" --> DAS
    DAPP -- "serves /content-assets/* to signed-in readers" --> DAS

    PROD -- "OIDC" --> PSTS
    PROD -- "upload" --> PS3
    PS3 -- "S3 event" --> PL
    PL -- "HTTPS: sync header + KMS-signed token" --> PWAF --> PAPP
    PAPP -- "read changed files" --> PS3
    PAPP -- "one audited transaction" --> PDB
    PAPP -- "copy images" --> PAS
    PAPP -- "serves /content-assets/* to signed-in readers" --> PAS
```

GitHub only ever reaches STS and the upload bucket, with credentials that last for one run and can only put new objects. It never reaches the Lambda, the app or the database. A development run can't get production credentials: the production role trusts only `content-production` on `main`, in another account. The Lambda's sync header opens only `POST /internal/content-sync`, and CloudFront's own origin value never opens `/internal/*`.

## What happens when something fails

```mermaid
flowchart TD
    A["Pull request or merge"] --> B{"Workflow check passes?"}
    B -- No --> B1["Nothing uploaded.<br/>Fix the file"]
    B -- Yes --> P{"Production only:<br/>still the tip of main?"}
    P -- No --> P1["Nothing uploaded.<br/>A newer run syncs instead"]
    P -- "Yes, or development" --> C["Objects and manifest uploaded"]
    C --> L{"Manifest matches its schema<br/>in the Lambda?"}
    L -- No --> L1["Not sent, alarm"]
    L -- Yes --> W{"Regional WAF:<br/>sync header on the sync path?"}
    W -- No --> W1["Refused at the load balancer, logged"]
    W -- Yes --> E{"Token valid?"}
    E -- No --> E1["401, nothing written, logged and alarmed"]
    E -- Yes --> M{"Mode allowed here,<br/>and newer than the last run?"}
    M -- No --> M1["Run recorded and refused, nothing written"]
    M -- Yes --> D{"Lambda gets 202?"}
    D -- No --> D1["S3 retries twice,<br/>then the dead-letter queue and an alarm.<br/>Re-run the newest workflow run"]
    D -- Yes --> F{"Manifest, files and limits<br/>valid on the Hub?"}
    F -- "No, such as a section this Hub doesn't have" --> F1["Run marked failed, nothing written.<br/>The environment keeps its pages"]
    F -- Yes --> G{"Transaction commits?"}
    G -- No --> G1["Rolled back, nothing written.<br/>The next sync tries again"]
    G -- Yes --> H["Live, with one audit row<br/>for each changed page"]
    G1 -.-> R["A deploy mid-run: marked failed on startup,<br/>the next sync tries again"]
```
