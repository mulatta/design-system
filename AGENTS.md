# Design System

This is the branding repository for mulatta.io, built around the Wongoji (manuscript paper) theme. What ships today is an Obsidian theme and a sequence plugin.

- **PRODUCT.md** says what is made and why: the outputs, who uses them, the scope, and the principles. Read it before making a new output or deciding whether a change is in scope.
- **DESIGN.md** says how the theme looks: tokens, typography, components, and the reasons for each. Read it before changing anything visible. `obsidian/theme/build.ts` turns its front-matter tokens into `--wg-*` variables, so colours and sizes change only in DESIGN.md.

## Environment

- The development environment, packages, and CI are all declared in this repository's nix flake. Nothing depends on configuration outside it.
- Run only programs the flake provides, through `nix develop -c <command>` or a flake output. A program of the same name on the host is not used, because its version differs and results stop reproducing. Format with `nix fmt`.
- The package manager is npm, and `package-lock.json` pins the versions.
- CI (nixbot) runs `nix flake check` and nothing else. That covers package builds and tests, type checks, formatting, the document checks, and on Linux the Obsidian commands that give a verdict (`obsidian-e2e`). `nix flake show` lists the checks. When CI fails, its output names what to fix.

## Commands

```sh
nix develop -c npm run lint            # lint DESIGN.md
nix develop -c npm run theme:build     # build/theme.css, without the font CSS
nix develop -c npm run plugin:test     # sequence plugin unit tests
nix develop -c npm run plugin:check    # plugin tsc
nix develop -c npm run plugin:build    # plugin bundle
nix develop -c npm run obsidian:check  # harness tsc
nix develop -c npm run docs:check      # the docs check, locally
nix develop -c npm run docs:typecheck  # checks/ tsc
```

To run one test, give `node --test` the file and a name pattern:

```sh
nix develop -c node --test --test-name-pattern=GenBank obsidian/sequence-plugin/src/format.test.ts
```

To build one check, run `nix build .#checks.<system>.<name> --no-link`. `nix flake show` gives the names.

## Structure

### From tokens to theme

`build.ts` puts DESIGN.md's top-level tokens on `body`, and `colors.light.*` and `colors.dark.*` on `.theme-light` and `.theme-dark`.

After the variable block it appends the CSS in `obsidian/theme/src/` in the order of the `partials` array in `build.ts`. A new CSS file reaches the theme only once it is in that array.

`nix/fonts/` subsets the fonts and writes `fonts.css`. The theme package in nix puts that file before the theme, but `theme:build` output has no fonts. The devshell passes the font package's path as `WONGOJI_FONTS`, and the harness only reads that value. After a change under `nix/fonts/`, enter the devshell again to see the new fonts.

### Sequence plugin

`obsidian/sequence-plugin/` renders `fasta`, `dna`, `rna`, and `protein` code blocks in GenBank layout. A theme cannot run JavaScript, so the plugin is separate. Parsing and layout live in `src/format.ts`. Only `src/main.ts` touches the Obsidian API. The theme's `sequence.css` paints the blocks' colours and shapes.

### Harness

`obsidian/testbed/obsidian.ts` is the entry point: it takes a command name and calls that command's function. Each command has its own file, and shared code lives in `run.ts`. The rows a verdict command checks are a table inside its file. The `docs` check reads those tables and compares them with the verify skill.

## Workflow

### Changing the design

1. Settle the problem and the criteria first.
2. Show a mock-up in the real app.
3. Implement only the approved mock-up.

### After changing the theme or the harness

Below, `obs` is short for `nix develop -c node obsidian/testbed/obsidian.ts`. After editing DESIGN.md, `obsidian/theme/src/`, or plugin source, run `obs sync` first. After editing a fixture note, `launch` again.

CI runs the commands that give a verdict (`doctor`, `editcheck`, `pairs`, `joins`, `seqcheck`). Running them locally first saves a round trip through CI. The commands below give no verdict, so CI cannot see what they show. When a change touches what one covers, run it and look at the output.

| Command | When |
|---|---|
| `obs shot` | Anything visible changed. Light and dark, desktop and `--mobile` |
| `obs layers` | The tone of a surface changed |
| `obs compare` | A change can reach a component's size or position |

The `verify-obsidian-theme` skill says what each command looks at and how to run it. The default run is `agent`. Run `main` is the user's own window, started with `npm run obsidian`. Do not drive or stop it.

To ask the running app something, use `obs drive <probe.ts>`. Do not attach another script to the run's port: it would skip the page-error check and the vault restore.

When writing or changing a harness check, follow the authoring rules in the `verify-obsidian-theme` skill.

### Commits

The subject is `<area>: <lowercase imperative>`. Areas include `testbed`, `obsidian-theme`, `obsidian-sequence-plugin`, `skills`, `design`, `checks`, `product`, and `flake`.

### Pull requests

A PR is complete in itself, documents and code together. Once it merges, no document may still describe what the PR changed as it was before.

Where a check covers a document, `nix flake check` fails when the two disagree and prints the file to fix. Nothing checks the rows below, so keep them in step by hand. Before enqueueing, search the documents for the terms the change replaced, and confirm none remain.

| Changed | Document to update in the same PR |
|---|---|
| A commit that changes the look after a mock-up is approved | DESIGN.md prose and tokens |
| `pairDiffs` in `pairs.ts` | The list in DESIGN.md's "Reading and editing" section |
| Behaviour of the theme or the harness | The matching `features/` file |
| Outputs, users, scope, or principles | PRODUCT.md |

For example, sequence plugin work merged more than once without PRODUCT.md and DESIGN.md brought into step in the same PR. Every check passed.
