# ImageDepot LTS Policy

## First LTS release

- Version: **2.0.0 LTS**
- Release channel: stable
- Support window ends: **2027-12-19**
- Runtime index: MySQL 8.0+ (MySQL 8.4 LTS recommended)

## Scope during the LTS window

Prioritized maintenance includes:
- Critical and high-severity security fixes affecting ImageDepot.
- Data-loss, index-corruption and crash-recovery defects.
- MySQL migration, transaction and filesystem-repair correctness.
- Compatibility fixes for supported Node.js 24 and Linux x86_64/glibc runtime packaging.
- Docker build and release pipeline repairs.

New feature development may target a later feature line. Backporting is based on risk and compatibility; not every feature release is automatically included in the LTS line.

## Compatibility promises

- Existing random API endpoints remain supported.
- Existing identity headers X-Image-ID, X-Image-Type and X-Image-Key remain. X-Image-UID is added as the permanent identity.
- Numeric IDs are compactable positions and may change after tail-to-gap repair. Consumers requiring a stable identity must store X-Image-UID.
- The 2.0.0 database schema is migrated using versioned schema_migrations and is not compatible with the 1.4.0 runtime as a replacement for its JSON index.
- The portable archive targets Linux x86_64/glibc. Other architectures require their own validated build.

## Release quality gates

A release is considered stable only after:
1. Unit tests and MySQL 8.4 integration tests pass.
2. Docker runtime smoke test connects to MySQL and reaches /healthz.
3. Linux x86_64 portable runtime smoke test connects to MySQL and reaches /healthz.
4. JSON migration, pending recovery, duplicate handling, delete detection, tail compaction and repair-journal recovery tests pass.
5. Release assets and GHCR digest are recorded in the release notes.

LTS status does not imply that every deployment environment has been validated. Production upgrades must follow the migration guide and verify their own MySQL connectivity, filesystem permissions and backups.
