# Running it

## Node commands

You need Node 24 (24.15 was used; `engines` says `>=24`). `npm ci` installs Next.js, React, TypeScript and playwright-core.

```sh
git clone https://github.com/hasnaat93/specgate-dev.git
cd specgate-dev
npm ci
npm test                    # all tests, no model, no network
npm run eval:gate           # the gate cases
npm run verify:recordings   # stored recordings
npm run dev                 # the site on http://localhost:3000
```

The site reads `public/data/`, which is committed. `npm run build:data` rebuilds it from `recordings/` and `evals/results/`. `npm run build` writes the static site to `out/`.

## Platforms

- **Windows.** Where most of this was run. Install Git for Windows (the recorder and `sample:test` find Git Bash and run `./mvnw` through it). For the Java parts install JDK 21 and set `JAVA_HOME`. If it is not set, the scripts look for the newest `jdk-21*` folder in the JDK folder that an IDE keeps in your home folder, and stop with an error if there is none. `npm run sample:test` then runs the 14 sample tests offline from a copy of `sample-app` whose path contains a space. Maven needs its dependencies in the local cache already, because the run is offline.
- **Linux and macOS.** The recorder, the process code (`bash`, process-group kill) and `npm run sample:test` have POSIX branches that were written but never run by hand. CI also runs `npm test` on `ubuntu-latest` (`.github/workflows/ci.yml`; green in run `51742807232`). Nothing was run on macOS. Maven still needs JDK 21 and a `JAVA_HOME`.

## Using the plugin on a Java and Maven repository

```sh
claude --plugin-dir <path-to-this-repo>/plugin
```

A project opts in by having `.specgate/config.json` in the folder Claude Code is started in (started in a subfolder, the hooks do nothing). Without it both hooks print nothing and write nothing, so installing the plugin changes nothing in other projects. In the target repo, copy `plugin/templates/config.json` to `.specgate/config.json` and adjust the globs. Add a short `CLAUDE.md` with the build command (`sample-app/CLAUDE.md` is the model). Approve a spec with `node <path-to-this-repo>/plugin/bin/specgate.mjs approve <feature> --by <your name> --mode human`.

In an opted-in project the hook allows every call the gate allows, so it skips Claude Code's own permission prompt for those calls. Do not use it as the only control if you want your prompts back.

## Commands that spend money

Only if you want to.

- `npm run record -- <run-id>` records one run with your own `claude` login. Read `record/run.mjs` and `record/caps.json` first. The three published runs cost about US$0.11 in all, on `claude-haiku-5-5`.
- `npm run eval:model -- --n 3` runs the model eval, about US$0.11.
