# Related repositories

All three are private. Don't copy values from them (account IDs, ARNs, hostnames, keys, emails) into this repository, which is public.

## alphagov/gds-hub-infra

The account-level infrastructure for the Hub: the account bootstrap, the runtime roles the service and tasks run as, the CodeBuild pipeline and the roles people assume to work in the account. It has its own reviewed plan and apply workflows. This repository keeps the service infrastructure, the buildspecs and the workflows that start builds.

It holds personal data. Follow its `HANDLING_INSTRUCTIONS.md`, and don't read the files its `.claude/settings.json` denies.

## alphagov/ee-engineering-hub-infrastructure

The current Hub's infrastructure, including the Lambda@Edge sign-in function (`edge-lambda/`, deployed by `terraform/app/sso-edge-lambda.tf`). The function signs people in with Google and sets a `TOKEN` cookie holding a JWT signed with RS256. The token's claims are `sub` (the email address), `aud` (the host the request was made to), `iat` and `exp`. It has no `iss`, `email` or `name` claim yet.

The function is attached to the current Hub's CloudFront distribution, not to the one in `infrastructure/terraform/modules/cdn`. The new Hub doesn't use it: it signs people in itself, and its `HUB_SESSION` cookie has a different name so the two can't clash.

## gds-hub-content (planned)

The long-form pages (policies, guidance, service guides, general pages and What's new) and the images they use, as markdown files, written and reviewed as pull requests. Its workflows only upload to S3, and the Hub syncs from there (Phase 16 in `docs/build-plan.md`, and [content-workflow/](content-workflow/content-repo-plan.md)). It is pending, and will be delivered in future.
