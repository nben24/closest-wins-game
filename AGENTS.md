# Closest Wins: instructions for coding agents

A daily number guessing game (Next.js 16, TypeScript, Supabase Postgres, Vercel). **Before your first change, read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).** It explains the whole application. Then read the code you are about to change. If the guide is wrong or your change makes it outdated, update it in the same change.

## Rules that must never break

- The server owns time and score. Never trust either from the client.
- Never send an answer or other players' guesses before the round or day is finished for that player.
- Published challenges and finalized rounds are immutable. Correct a live question only by voiding it.
- Every admin page, action and route checks admin on the server (`requireAdminPage` or `requireAdmin`).
- Inside `db.tx`, use only the `sql` argument. A `getDb()` query there deadlocks.
- Take the matching lock in `src/lib/server/locks.ts` before a "check, then write" step.
- Every AI request goes through `paidStep` and calls its gate, or the spending limits stop working.
- Never edit an applied migration. Add a new one. New tables need RLS and revoked privileges.
- Use `now()` and `today()` on the server, not `new Date()`. Game dates are New York `YYYY-MM-DD` strings.
- Server files import only components or types from `"use client"` files.
- Never commit secrets or `.env*` files, except `.env.example`. Never run scripts against the live database unless the user asks.

## Before you finish

```bash
npm run lint
npm run typecheck
npm test
```

There is no CI, so these are the only safety net. Add a test for changed behavior. For changes to pages or the play flow, also run `npm run test:e2e`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
