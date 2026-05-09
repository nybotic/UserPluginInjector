# Equicord User Plugin Injector

Paste GitHub repositories or local plugin repositories into one command and this tool will:

1. find or clone an Equicord source checkout,
2. copy one or more user plugins into `src/userplugins`,
3. run `pnpm install` when dependencies are missing,
4. build Equicord,
5. run `pnpm inject`.

It follows Equicord's user plugin layout: every plugin is installed as
`src/userplugins/<pluginName>/index.ts` or `index.tsx`.

## Requirements

- Node.js 18+
- Git
- pnpm

For the Windows release `.exe`, Node.js is bundled, but Git and pnpm still need to be installed because the injector uses them to clone repositories and build Equicord.

## Usage

From this folder:

```sh
npm start -- <github-or-git-url-or-local-path> [...]
```

Launch the local UI:

```sh
npm run ui
```

Then open `http://127.0.0.1:3897`.
The UI includes browse buttons for local plugin folders, existing Equicord checkouts, and Discord install paths. When the Discord path is blank, the injector auto-detects installed Discord branches from the current user's environment.

## Windows EXE

Download `UserPluginInjector.exe` from the latest GitHub release and run it. It starts the local UI server and opens the browser automatically.

Build the executable locally:

```sh
npm install
npm run build:exe
```

After installing/linking globally:

```sh
eupi <github-or-git-url-or-local-path> [...]
```

## Examples

Install one GitHub plugin repository. If `C:\Documents\Equicord` does not exist, the tool clones Equicord there first.

```sh
npm start -- https://github.com/example/my-equicord-plugin
```

Install multiple local plugin repositories into an existing Equicord checkout. Existing same-name plugins are replaced automatically.

```sh
npm start -- ./myPlugin ./plugin-pack --equicord C:/dev/Equicord
```

Build with developer plugins:

```sh
npm start -- ./myPlugin --equicord C:/dev/Equicord --dev
```

Copy plugins only:

```sh
npm start -- ./myPlugin --equicord C:/dev/Equicord --no-build --no-inject
```

Preview what would be installed:

```sh
npm start -- ./myPlugin ./plugin-pack --equicord C:/dev/Equicord --dry-run
```

## Supported Plugin Repository Shapes

A single plugin repo:

```text
myPlugin/
  index.ts
```

A plugin pack repo:

```text
myPluginPack/
  firstPlugin/
    index.ts
  secondPlugin/
    index.tsx
```

The tool ignores `.git`, `node_modules`, and `dist` while copying plugins.

## Options

```text
-e, --equicord <path>   Existing Equicord checkout. Defaults to EQUICORD_PATH or C:\Documents\Equicord.
    --clone-into <path> Where to clone Equicord if --equicord is not supplied.
    --discord-branch <branch>
                          Discord branch to patch: auto, stable, ptb, or canary.
    --discord-location <path>
                          Optional explicit Discord install path.
-f, --force             Deprecated. Existing plugins are replaced automatically.
    --dev               Run pnpm build --dev instead of pnpm build.
    --install           Always run pnpm install before building.
    --no-install        Never run pnpm install automatically.
    --no-build          Copy plugins only.
    --no-inject         Build but do not run the Equicord installer.
    --dry-run           Discover plugins without copying, building, or injecting.
-h, --help              Show help.
```
