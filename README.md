# Autopilot

Autopilot will turn eligible issues into verified draft pull requests for human
review. It currently contains only the local development setup and the first
policy check. See [plan.md](plan.md) for the roadmap and progress.

## Local setup

Use Node.js 26.13.0 (see `.nvmrc`; with nvm, run `nvm install`).
With that Node version active, install and use pnpm 11.9.0:

```sh
npm install --global pnpm@11.9.0
pnpm install --frozen-lockfile
```

After installing dependencies, these checks run offline without credentials,
Docker, or a database:

```sh
pnpm build
pnpm lint
pnpm format:check
pnpm test
```
