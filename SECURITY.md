# Security policy

Please do not include credentials, access tokens, private user data, or a live
database in a public issue. Report a vulnerability privately to the repository
maintainer through GitHub's private vulnerability reporting feature.

The JSON database at `data/db.json` is runtime-only and intentionally ignored.
Production deployments must provide strong, independent values for
`JWT_SECRET`, `ADMIN_SECRET`, and `ADMIN_PASSWORD`.
