# @zylem/website

Docusaurus 3 docs for `@zylem/game-lib`.

```bash
pnpm docs:dev    # http://localhost:3080
pnpm docs:build
```

Generated API pages land in `docs/api/` (gitignored). The public TypeDoc JSON for the npm package is still emitted by `packages/game-lib` as `./api/typedoc`.

Edit `api-reference.md` for the API landing page and `api-sidebar.ts` to assign modules or individual exports to documentation domains.
