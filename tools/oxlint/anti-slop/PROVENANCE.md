# Provenance: anti-slop rules in pi-flows

This folder holds six Oxlint rules copied from anti-slop, the helpers they import, and the ESLint Stylistic code one of them needs. pi-flows reads and owns these files; nothing installs them from a package. `oxlint.config.ts` turns the rules on, and `index.ts` here registers them.

## Source

- Repository: https://github.com/dmmulroy/anti-slop
- Commit: `63dbb09f73438e550a6991dc6d778f979ffbf183` ("docs: recommend cloudflare/oxlint-config over anti-slop", committed 2026-11-20). Files were taken from its `src/` folder on 2026-12-02.
- Licence: MIT. The upstream `LICENSE` is copied here unchanged.
- Upstream pins `oxlint` and `@oxlint/plugins` at 1.78.0. pi-flows runs 1.96.0 (see Versions).

## Copied files

Each copied file is byte-identical to the file at the commit above (checked with `cmp`).

| Here | Upstream path under `src/` |
| --- | --- |
| `rules/no-module-mocking.ts` | `rules/no-module-mocking.ts` |
| `rules/no-runtime-typeof.ts` | `rules/no-runtime-typeof.ts` |
| `rules/no-shape-in-symbol-names.ts` | `rules/no-shape-in-symbol-names.ts` |
| `rules/no-unknown-parameters.ts` | `rules/no-unknown-parameters.ts` |
| `rules/require-readable-spacing.ts` | `rules/require-readable-spacing.ts` |
| `rules/require-safety-comment-for-type-assertion.ts` | `rules/require-safety-comment-for-type-assertion.ts` |
| `shared/scope.ts` | `shared/scope.ts` |
| `shared/function-parameters.ts` | `shared/function-parameters.ts` |
| `vendor/eslint-stylistic/padding-line-between-statements.ts` | `vendor/eslint-stylistic/padding-line-between-statements.ts` |
| `vendor/eslint-stylistic/padding-line-ast.ts` | `vendor/eslint-stylistic/padding-line-ast.ts` |
| `vendor/eslint-stylistic/padding-line-options.d.ts` | `vendor/eslint-stylistic/padding-line-options.d.ts` |
| `vendor/eslint-stylistic/LICENSE` | `vendor/eslint-stylistic/LICENSE` |
| `vendor/eslint-stylistic/UPSTREAM.md` | `vendor/eslint-stylistic/UPSTREAM.md` |
| `LICENSE` | `LICENSE` (repository root) |

`shared/scope.ts` and `shared/function-parameters.ts` are the only shared helpers the six rules import. Neither imports anything besides `@oxlint/plugins` types.

## Written here

- `index.ts` registers only the six rules above, under the names `no-module-mocking`, `no-runtime-typeof`, `no-shape-in-symbol-names`, `no-unknown-parameters`, `require-readable-spacing` and `require-safety-comment-for-type-assertion`. Upstream's `src/index.ts` also registers twelve generic rules that `@cloudflare/oxlint-config` already carries, and the Effect rules in `src/effect/` are left out.

## Left out

- `*.test.ts` files: upstream's own tests. They run under `tsx` with upstream's harness, not this repo's.
- The twelve generic rules that `@cloudflare/oxlint-config` carries (`no-array-filter-map`, `no-chained-type-assertions`, `no-conditional-empty-object-spread`, `no-known-value-widening`, `no-object-parameters`, `no-reduce-accumulator-copy`, `no-reflect-apply`, `no-reflect-get`, `no-unknown-returns`, `no-unknown-type-aliases`, `no-unsafe-dictionary-type`, `no-widen-then-assert`).
- `src/effect/`: anti-slop's five Effect rules. pi-flows does not use Effect.
- `skills/`, `scripts/`, upstream `package.json`, and its lockfile: upstream's installer skill and build tooling. The installer skill was not run.

## Local changes

- None to the rule code, the helpers, or the stylistic vendor code.
- Versions: `oxlint` and `@oxlint/plugins` are both 1.96.0, exact-pinned in `package.json`, because anti-slop's README requires the two to match. All six rules registered and fired on that pair, so no vendored file needed an API fix.
- Evidence, from `npm run lint` on this commit's tree: the four rules `no-runtime-typeof`, `no-unknown-parameters`, `require-readable-spacing` and `require-safety-comment-for-type-assertion` fire on pi-flows' own files. `no-module-mocking` and `no-shape-in-symbol-names` do not fire on any pi-flows file, so they were checked with a scratch file (`vi.mock(...)` and an interface named `UserShape`), which reported both and was then deleted.

## Lint scope

`oxlint.config.ts` ignores `tools/oxlint/anti-slop/**`, so this vendored code is not linted by pi-flows' own rules. Linting it would hold upstream's code to the rules it defines, and any change to it should be a deliberate re-copy from a new commit.

## Updating

Pick a newer commit of anti-slop's `src/`, compare each copied file against it, port changes, and update the commit hash and the file table above. Keep `LICENSE` and the stylistic `LICENSE` with the code.
