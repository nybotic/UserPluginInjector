import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const EQUICORD_REPO = "https://github.com/Equicord/Equicord.git";
const ENTRY_FILES = new Set(["index.ts", "index.tsx"]);
const DEFAULT_EQUICORD_PATH = "C:\\Documents\\Equicord";
const DISCORD_BRANCHES = new Map([
  ["stable", "Discord"],
  ["ptb", "DiscordPTB"],
  ["canary", "DiscordCanary"]
]);

export class UserFacingError extends Error {
  constructor(message) {
    super(message);
    this.name = "UserFacingError";
  }
}

export function createOptions(argv) {
  const options = {
    sources: [],
    equicordPath: process.env.EQUICORD_PATH || "",
    cloneInto: "",
    build: true,
    inject: true,
    dev: false,
    discordBranch: "auto",
    discordLocation: "",
    pnpmInstall: "auto",
    dryRun: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--equicord":
      case "-e":
        options.equicordPath = requireValue(argv, ++index, arg);
        break;
      case "--clone-into":
        options.cloneInto = requireValue(argv, ++index, arg);
        break;
      case "--dev":
        options.dev = true;
        break;
      case "--discord-branch":
        options.discordBranch = requireValue(argv, ++index, arg);
        break;
      case "--discord-location":
        options.discordLocation = requireValue(argv, ++index, arg);
        break;
      case "--force":
      case "-f":
        options.force = true;
        break;
      case "--no-build":
        options.build = false;
        break;
      case "--no-inject":
        options.inject = false;
        break;
      case "--install":
        options.pnpmInstall = "always";
        break;
      case "--no-install":
        options.pnpmInstall = "never";
        break;
      case "--dry-run":
        options.dryRun = true;
        options.build = false;
        options.inject = false;
        options.pnpmInstall = "never";
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        if (arg.startsWith("-")) {
          throw new UserFacingError(`Unknown option: ${arg}`);
        }
        options.sources.push(arg);
    }
  }

  return options;
}

export async function run(options, log = console.log) {
  if (options.help) {
    log(helpText());
    return;
  }

  if (options.sources.length === 0) {
    throw new UserFacingError("Add at least one GitHub/Git URL or local plugin repository path.");
  }

  await ensureCommand("git");
  if (options.build || options.inject || options.pnpmInstall !== "never") {
    await ensureCommand("pnpm");
  }

  const equicordPath = await resolveEquicordPath(options, log);
  const userPluginsPath = join(equicordPath, "src", "userplugins");

  if (!existsSync(join(equicordPath, "package.json")) || !existsSync(join(equicordPath, "src"))) {
    throw new UserFacingError(`${equicordPath} does not look like an Equicord source checkout.`);
  }

  if (!options.dryRun) {
    await mkdir(userPluginsPath, { recursive: true });
  }

  const tempRoot = await mkdtemp(join(tmpdir(), "equicord-userplugins-"));
  const installed = [];

  try {
    for (const source of options.sources) {
      const materialized = await materializeSource(source, tempRoot, log);
      const plugins = await discoverPlugins(materialized.path, materialized.name);

      if (plugins.length === 0) {
        throw new UserFacingError(`No plugin folders found in ${source}. Expected index.ts or index.tsx.`);
      }

      for (const plugin of plugins) {
        const destination = join(userPluginsPath, plugin.name);
        log(`${options.dryRun ? "Would install" : "Installing"} ${plugin.name}`);

        if (!options.dryRun) {
          if (existsSync(destination)) {
            log(`Replacing existing ${plugin.name}`);
            await rm(destination, { recursive: true, force: true });
          }

          await cp(plugin.path, destination, {
            recursive: true,
            filter: shouldCopyPluginFile
          });
        }

        installed.push(plugin.name);
      }
    }

    if (options.dryRun) {
      log(`Dry run complete. Found plugins: ${installed.join(", ")}`);
      return;
    }

    await maybeInstallDependencies(equicordPath, options, log);

    if (options.build) {
      await runCommand("pnpm", ["build", ...(options.dev ? ["--dev"] : [])], equicordPath, log);
    }

    if (options.inject) {
      await runInstaller(equicordPath, options, log);
    }

    log(`Done. Installed ${installed.length} plugin${installed.length === 1 ? "" : "s"}.`);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function runInstaller(equicordPath, options, log) {
  const args = ["scripts/runInstaller.mjs", "--", "--install"];

  const discordLocation = options.discordLocation
    ? resolvePath(options.discordLocation)
    : detectDiscordInstall(options.discordBranch)?.path;

  if (discordLocation) {
    log(`Using Discord install: ${discordLocation}`);
    args.push("-location", discordLocation);
  } else if (options.discordBranch) {
    args.push("-branch", options.discordBranch);
  }

  await runCommand(process.execPath, args, equicordPath, log);
}

export function detectDiscordInstall(branch = "auto") {
  const installs = detectDiscordInstalls();
  if (branch && branch !== "auto") {
    return installs.find((install) => install.branch === branch) || null;
  }

  return installs[0] || null;
}

export function detectDiscordInstalls() {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) {
    return [];
  }

  const installs = [];
  for (const [branch, folder] of DISCORD_BRANCHES) {
    const path = join(process.env.LOCALAPPDATA, folder);
    if (existsSync(path)) {
      installs.push({ branch, label: branchLabel(branch), path });
    }
  }

  return installs;
}

async function resolveEquicordPath(options, log) {
  if (options.equicordPath) {
    return resolvePath(options.equicordPath);
  }

  const defaultPath = options.cloneInto
    ? resolvePath(options.cloneInto)
    : DEFAULT_EQUICORD_PATH;

  if (existsSync(defaultPath)) {
    return defaultPath;
  }

  log(`No Equicord checkout supplied. Cloning ${EQUICORD_REPO}`);
  await mkdir(dirname(defaultPath), { recursive: true });
  await runCommand("git", ["clone", EQUICORD_REPO, defaultPath], process.cwd(), log);
  return defaultPath;
}

async function materializeSource(source, tempRoot, log) {
  if (isRemoteSource(source)) {
    const target = join(tempRoot, randomUUID());
    const name = repoNameFromRemote(source);
    log(`Cloning ${source}`);
    await runCommand("git", ["clone", "--depth", "1", source, target], process.cwd(), log);
    return { path: target, name };
  }

  const localPath = resolvePath(source);
  if (!existsSync(localPath)) {
    throw new UserFacingError(`Local source does not exist: ${localPath}`);
  }
  return { path: localPath, name: basename(localPath) };
}

async function discoverPlugins(sourcePath, fallbackName) {
  const sourceStats = await stat(sourcePath);
  if (!sourceStats.isDirectory()) {
    throw new UserFacingError(`${sourcePath} is not a directory.`);
  }

  const files = await readdir(sourcePath, { withFileTypes: true });
  const entry = files.find((file) => file.isFile() && ENTRY_FILES.has(file.name));

  if (entry) {
    return [{ name: normalizePluginName(fallbackName || basename(sourcePath)), path: sourcePath }];
  }

  const plugins = [];
  for (const file of files) {
    if (!file.isDirectory() || file.name === "node_modules" || file.name === ".git") {
      continue;
    }

    const childPath = join(sourcePath, file.name);
    const childFiles = await readdir(childPath, { withFileTypes: true });
    const hasEntry = childFiles.some((childFile) => childFile.isFile() && ENTRY_FILES.has(childFile.name));

    if (hasEntry) {
      plugins.push({ name: normalizePluginName(file.name), path: childPath });
    }
  }

  return plugins;
}

async function maybeInstallDependencies(equicordPath, options, log) {
  if (options.pnpmInstall === "never") {
    return;
  }

  if (options.pnpmInstall === "always" || !existsSync(join(equicordPath, "node_modules"))) {
    await runCommand("pnpm", ["install"], equicordPath, log);
  }
}

async function ensureCommand(command) {
  const checker = process.platform === "win32" ? "where.exe" : "command";
  const args = process.platform === "win32" ? [command] : ["-v", command];

  try {
    await runQuietCommand(checker, args);
  } catch {
    throw new UserFacingError(`Required command not found on PATH: ${command}`);
  }
}

function runQuietCommand(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(platformCommand(command), args, {
      shell: process.platform !== "win32",
      stdio: "ignore"
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        reject(new UserFacingError(`${command} exited with code ${code}.`));
      }
    });
  });
}

function runCommand(command, args, cwd, log) {
  log(`> ${command} ${args.join(" ")}`);
  const spawnOptions = commandSpawnOptions(command, args);

  return new Promise((resolvePromise, reject) => {
    const child = spawn(spawnOptions.command, spawnOptions.args, {
      cwd,
      shell: spawnOptions.shell,
      stdio: ["ignore", "pipe", "pipe"]
    });

    child.stdout.on("data", (chunk) => process.stdout.write(chunk));
    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        reject(new UserFacingError(`${command} exited with code ${code}.`));
      }
    });
  });
}

function shouldCopyPluginFile(source) {
  const parts = source.split(/[\\/]/);
  return !parts.includes(".git") && !parts.includes("node_modules") && !parts.includes("dist");
}

function platformCommand(command) {
  if (process.platform === "win32" && command === "pnpm") {
    return "pnpm.cmd";
  }
  return command;
}

function commandSpawnOptions(command, args) {
  if (process.platform === "win32" && command === "pnpm") {
    return {
      command: "cmd.exe",
      args: ["/d", "/s", "/c", ["pnpm", ...args].map(quoteWindowsArg).join(" ")],
      shell: false
    };
  }

  return {
    command: platformCommand(command),
    args,
    shell: false
  };
}

function quoteWindowsArg(value) {
  if (!/[\s"&|<>^]/.test(value)) {
    return value;
  }

  return `"${value.replace(/"/g, '\\"')}"`;
}

function branchLabel(branch) {
  switch (branch) {
    case "stable":
      return "Stable";
    case "ptb":
      return "PTB";
    case "canary":
      return "Canary";
    default:
      return branch;
  }
}

function repoNameFromRemote(source) {
  const withoutTrailingSlash = source.replace(/[\\/]$/, "");
  const name = withoutTrailingSlash.split(/[/:]/).pop() || "userPlugin";
  return name.replace(/\.git$/i, "");
}

function normalizePluginName(name) {
  const cleaned = name
    .replace(/\.git$/i, "")
    .replace(/[^a-zA-Z0-9]+(.)/g, (_, char) => char.toUpperCase())
    .replace(/^[^a-zA-Z]+/, "");

  if (!cleaned) {
    return "userPlugin";
  }

  return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
}

function resolvePath(path) {
  return isAbsolute(path) ? path : resolve(process.cwd(), path);
}

function isRemoteSource(source) {
  return /^(https?:\/\/|git@|ssh:\/\/)/i.test(source);
}

function requireValue(argv, index, option) {
  const value = argv[index];
  if (!value || value.startsWith("-")) {
    throw new UserFacingError(`${option} requires a value.`);
  }
  return value;
}

export function helpText() {
  const executable = basename(process.argv[1] || "eupi");
  return `Equicord User Plugin Injector

Usage:
  ${executable} [options] <github-or-git-url-or-local-path> [...]

Examples:
  ${executable} https://github.com/example/my-equicord-plugin
  ${executable} ./myPlugin ./plugin-pack --equicord C:/dev/Equicord --dev

Options:
  -e, --equicord <path>   Existing Equicord checkout. Defaults to EQUICORD_PATH or C:\\Documents\\Equicord.
      --clone-into <path> Where to clone Equicord if --equicord is not supplied.
      --discord-branch <branch>
                            Discord branch to patch: auto, stable, ptb, or canary. Defaults to auto.
      --discord-location <path>
                            Optional explicit Discord install path.
  -f, --force             Deprecated. Existing plugins are replaced automatically.
      --dev               Run pnpm build --dev instead of pnpm build.
      --install           Always run pnpm install before building.
      --no-install        Never run pnpm install automatically.
      --no-build          Copy plugins only.
      --no-inject         Build but do not run the Equicord installer.
      --dry-run           Discover plugins without copying, building, or injecting.
  -h, --help              Show this help.

Plugin repositories can be either:
  - a single plugin folder containing index.ts or index.tsx
  - a pack repository containing child folders that each contain index.ts or index.tsx`;
}
