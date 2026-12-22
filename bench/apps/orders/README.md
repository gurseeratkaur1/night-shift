# Orders API

A small HTTP API for customers, their users and their orders. Node, plain SQL through `pg`, no framework.

```
pnpm install
DATABASE_URL=postgres://... pnpm migrate
DATABASE_URL=postgres://... PORT=3000 pnpm start
BASE_URL=http://127.0.0.1:3000 pnpm test
```

The tests talk to a running server through `BASE_URL`, and that server uses a real database.
Migrations are the SQL files in `migrations/`. They run once each, in the order of their names.
