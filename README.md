# Marketing Platform

Multi-tenant platform combining **digital advertising management** (Google Ads, Meta Ads),
a **sales CRM** and **AI marketing intelligence**.

Current state: **Milestone 02 — Foundation hardening & advertising integrations.** On top of
the M1 foundation (authentication, organizations, RBAC, tenant isolation, audit logging),
organizations can connect **Google Ads** and **Meta Ads** through OAuth, select accounts, and
synchronize campaign / ad group / ad set / ad metadata in the background (read-only). OAuth
tokens are encrypted at rest. Analytics, CRM and AI modules are later milestones and appear
in the UI as clearly marked placeholders.

## Quick start

Requirements: Node.js ≥ 22.12, npm ≥ 10, Docker (or MongoDB Atlas + a managed Redis).

```bash
npm install
docker compose up -d            # Redis + MongoDB replica set
cp .env.example .env            # set MONGODB_URI/REDIS_URL, generate JWT secrets + TOKEN_ENCRYPTION_KEY
npm run dev                     # API on :4000, web on :3000
npm run dev:worker              # background synchronization
```

Open http://localhost:3000, create an account, then create your first organization.

| Command | What it does |
|---|---|
| `npm run dev` | API (watch) + web (dev server) |
| `npm run dev:worker` | BullMQ worker (requires `REDIS_URL`) |
| `npm run typecheck` | TypeScript across all workspaces |
| `npm run lint` | ESLint (zero warnings allowed) |
| `npm test` | All test suites (API tests start an in-memory MongoDB) |
| `npm run build` | Production builds (API bundle + Next.js) |
| `npm run start:api` / `start:web` / `start:worker` | Run production builds |
| `npm run check` | typecheck → lint → test → build |

## Layout

```
apps/
  api/        Express 5 REST API (modular monolith, domain modules)
  web/        Next.js 16 App Router dashboard
packages/
  config/     Zod environment schemas, shared tsconfig
  shared/     Roles, permissions, constants, error codes
  types/      API contracts (response envelope, DTOs)
  validators/ Zod request schemas used by API and web
docs/         Architecture and convention documentation
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Database](docs/DATABASE.md)
- [API conventions](docs/API_CONVENTIONS.md)
- [Authentication](docs/AUTHENTICATION.md)
- [Multi-tenancy](docs/MULTI_TENANCY.md)
- [RBAC](docs/RBAC.md)
- [Environment variables](docs/ENVIRONMENT_VARIABLES.md)
- [Development](docs/DEVELOPMENT.md)
- [Google Ads integration](docs/GOOGLE_ADS_INTEGRATION.md)
- [Meta Ads integration](docs/META_ADS_INTEGRATION.md)
- [OAuth & credential security](docs/OAUTH_SECURITY.md)
- [Synchronization engine](docs/SYNCHRONIZATION.md)
