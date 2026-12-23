# tools.nkwazi.io

Private tools behind passkey sign-in, running on one Cloudflare Worker with a D1 database.
The public site at nkwazi.io is the static page in the repository root and is separate from this.

This repository is public. Never commit data, keys or invite links.

## Roles

| Who | Can do |
|---|---|
| Site admin | Everything on every tool, and manages people |
| Admin on a tool | View and change that tool |
| Read on a tool | View that tool |
| No role | Doesn't see that the tool exists |

`src/index.ts` checks roles before any tool code runs. People and roles are managed at `/people`.

## Add a tool

1. Create `src/modules/<name>/index.ts` that exports a `ToolModule` (see `src/core/types.ts`).
   Every route has to state the role it needs. A route that changes data needs `admin`.
2. Add it to the list in `src/modules/index.ts`.
3. Put its page script in `public/assets/`. These files are public, so keep data out of them.
4. If it stores data, add a migration in `migrations/`.

## Develop

    npm install
    cp .dev.vars.example .dev.vars
    npm run dev
    npm run first-admin -- "Your name" --local
    npm test

## Deploy

    npm install
    npx wrangler login
    npm run deploy
    npm run first-admin -- "Your name"

`npm run deploy` creates the database the first time, publishes the Worker at tools.nkwazi.io and applies migrations.
`npm run first-admin` prints a one-time link that creates the first admin's passkey. If every admin loses their
passkeys, run it again. For later changes, only `npm run deploy` is needed.
