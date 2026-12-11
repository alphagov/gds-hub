# Related repositories

Both are private. Don't copy values from them (account IDs, ARNs, hostnames, keys, emails) into this repository, which is public.

## alphagov/gds-hub-infra

The account-level infrastructure for the Hub: the account bootstrap, the runtime roles the service and tasks run as, the CodeBuild pipeline and the roles people assume to work in the account. It has its own reviewed plan and apply workflows. This repository keeps the service infrastructure, the buildspecs and the workflows that start builds.

It holds personal data. Follow its `HANDLING_INSTRUCTIONS.md`, and don't read the files its `.claude/settings.json` denies.

## alphagov/ee-engineering-hub-infrastructure

The current Hub's infrastructure, including the Lambda@Edge sign-in function (`edge-lambda/`, deployed by `terraform/app/sso-edge-lambda.tf`). The function signs people in with Google and sets a `TOKEN` cookie holding a JWT signed with RS256. The token's claims are `sub` (the email address), `aud` (the host the request was made to), `iat` and `exp`. It has no `iss`, `email` or `name` claim yet.

The function is attached to the current Hub's CloudFront distribution, not to the one in `infrastructure/terraform/modules/cdn`.
