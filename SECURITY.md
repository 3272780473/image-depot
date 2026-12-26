# Security Policy

## Supported versions

Security fixes are prioritized for the current LTS release. The current LTS line is ImageDepot 2.0.x.

## Reporting

Please report security issues privately to the repository owner. Do not publish credentials, personal data, or exploitable details in a public issue. Include the affected version, deployment mode, impact and a minimal reproduction where safe.

## Security model

- The HTTP API is intentionally read-only and currently has no authentication. Anyone who can reach it can request random images and read aggregate counts through `/api/stats`.
- CORS is a browser policy, not authentication or network access control.
- Do not expose the application container port directly to the public Internet. Publish the API through a reverse proxy with TLS. The public random-image API intentionally has no authentication; rate limiting is not required by this deployment design.
- Docker Compose binds the published port to `127.0.0.1` by default. When a remote proxy requires access, bind only to a private interface and restrict source addresses with the host firewall.
- The host data directory is writable application state. Mount only the intended directory at `/data`, protect it from untrusted local users, and back up the image files and MySQL database together.
- Keep Docker, the host OS, Node.js base images and GitHub Actions dependencies updated.

See [Security hardening guide](docs/SECURITY-HARDENING.md) for deployment details.
