# Security Policy

## Reporting

Please report security issues privately to the repository owner rather than posting exploitable details in a public issue.

## Deployment notes

- Do not expose the host data directory as a writable public web root.
- Keep Docker and the host OS updated.
- Restrict network access to the API as appropriate for your environment.
- The API currently has no authentication; anyone who can reach it can request images and read aggregate counts.
- Mount only the intended image data directory into `/data`.
