# @finobix/web

React + Vite + TypeScript dashboard for Finobix personal finance.

## Run locally

1. Start MongoDB and the API server from the repository root:

   ```bash
   pnpm db:up
   pnpm server:dev
   ```

2. Start the web dashboard (listens on `http://localhost:5173`):

   ```bash
   pnpm web:dev
   ```

## Scripts

- `pnpm --filter @finobix/web dev` — start Vite dev server on port 5173
- `pnpm --filter @finobix/web build` — build production bundle into `dist/`
- `pnpm --filter @finobix/web typecheck` — run TypeScript type checking (`tsc --noEmit`)
- `pnpm --filter @finobix/web preview` — preview production build on port 5173

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:4000` | Base URL of `@finobix/server` (without trailing slash) |
