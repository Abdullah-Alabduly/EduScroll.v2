# Local Development Database (`/db`)

EduScroll uses a local, project-contained **SQLite** database (`db/eduscroll.dev.sqlite`) for development only.

- **Schema:** `db/schema.sql` (loaded automatically by `server/store.ts` on startup)
- **Database file:** `db/eduscroll.dev.sqlite` (auto-created on first boot, WAL mode, `PRAGMA foreign_keys = ON`, ignored by git so local user accounts are never committed)
- **Override path:** Set `SQLITE_DB_PATH` in `.env` if you want a custom local path

## Development Commands

- `npm run db:init` — Create/verify `db/eduscroll.dev.sqlite` from `db/schema.sql`
- `npm run db:inspect` — Show SQLite version and table row counts
- `npm run db:reset` — Wipe and recreate the local dev database from `db/schema.sql` (blocked when `NODE_ENV=production`)

## Production Deployment

When you are ready to deploy, provision the production **PostgreSQL 16** database specified in `/docs/05-database/` and configure `DATABASE_URL`.
