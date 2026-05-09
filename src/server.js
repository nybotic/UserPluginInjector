import { execFile, spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createOptions, detectDiscordInstall, detectDiscordInstalls, run } from "./injector.js";

const currentDir = typeof __dirname === "string"
  ? __dirname
  : fileURLToPath(new URL(".", import.meta.url));
const entryDir = process.pkg?.defaultEntrypoint
  ? dirname(process.pkg.defaultEntrypoint)
  : currentDir;
const rootDir = resolve(entryDir, "..");
const publicDir = join(rootDir, "public");
const jobs = new Map();

const port = Number(process.env.PORT || 3897);
const host = process.env.HOST || "127.0.0.1";

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);

    if (request.method === "POST" && url.pathname === "/api/jobs") {
      await createJob(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/browse") {
      await browseFolder(response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/discord-installs") {
      const branch = url.searchParams.get("branch") || "auto";
      sendJson(response, 200, {
        selected: detectDiscordInstall(branch),
        installs: detectDiscordInstalls()
      });
      return;
    }

    const eventMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)\/events$/);
    if (request.method === "GET" && eventMatch) {
      streamJob(eventMatch[1], request, response);
      return;
    }

    if (request.method === "GET") {
      await serveStatic(url.pathname, response);
      return;
    }

    sendJson(response, 405, { error: "Method not allowed" });
  } catch (error) {
    sendJson(response, 500, { error: error.message || "Unexpected server error" });
  }
});

server.listen(port, host, () => {
  const url = `http://${host}:${port}`;
  console.log(`Equicord User Plugin Injector UI`);
  console.log(`Serving UI from ${publicDir}`);
  console.log(`Open ${url}`);
  openBrowser(url);
});

async function createJob(request, response) {
  const payload = await readJson(request);
  const args = buildCliArgs(payload);
  const id = randomUUID();
  const job = {
    id,
    status: "running",
    logs: [],
    listeners: new Set(),
    startedAt: new Date().toISOString()
  };

  jobs.set(id, job);
  appendLog(job, `$ injector ${args.map(quoteArg).join(" ")}`);

  queueMicrotask(async () => {
    try {
      await run(createOptions(args), (line) => appendLog(job, line));
      job.status = "completed";
      job.exitCode = 0;
      appendLog(job, "Process exited with code 0.");
      emitJob(job, "done", { status: job.status, exitCode: 0 });
    } catch (error) {
      job.status = "failed";
      job.exitCode = 1;
      appendLog(job, `Error: ${error.message || "Unexpected injector failure"}`);
      appendLog(job, "Process exited with code 1.");
      emitJob(job, "done", { status: job.status, exitCode: 1 });
    }
  });

  sendJson(response, 202, { id });
}

function streamJob(id, request, response) {
  const job = jobs.get(id);
  if (!job) {
    sendJson(response, 404, { error: "Job not found" });
    return;
  }

  response.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive"
  });

  for (const line of job.logs) {
    writeEvent(response, "log", { text: line });
  }

  if (job.status === "running") {
    job.listeners.add(response);
    request.on("close", () => job.listeners.delete(response));
  } else {
    writeEvent(response, "done", { status: job.status, exitCode: job.exitCode });
    response.end();
  }
}

function appendLog(job, text) {
  const lines = text.replace(/\r/g, "").split("\n");
  for (const line of lines) {
    if (!line) {
      continue;
    }
    job.logs.push(line);
    emitJob(job, "log", { text: line });
  }
}

function emitJob(job, event, data) {
  for (const listener of job.listeners) {
    writeEvent(listener, event, data);
    if (event === "done") {
      listener.end();
    }
  }

  if (event === "done") {
    job.listeners.clear();
  }
}

function writeEvent(response, event, data) {
  response.write(`event: ${event}\n`);
  response.write(`data: ${JSON.stringify(data)}\n\n`);
}

function buildCliArgs(payload) {
  const sources = String(payload.sources || "")
    .split(/\r?\n/)
    .map((source) => source.trim())
    .filter(Boolean);

  if (sources.length === 0) {
    throw new Error("Add at least one GitHub/Git URL or local plugin path.");
  }

  const args = [...sources];
  const equicordPath = String(payload.equicordPath || "").trim();
  const cloneInto = String(payload.cloneInto || "").trim();

  if (equicordPath) {
    args.push("--equicord", equicordPath);
  }
  if (cloneInto) {
    args.push("--clone-into", cloneInto);
  }
  if (payload.discordBranch) {
    args.push("--discord-branch", String(payload.discordBranch));
  }
  const discordLocation = String(payload.discordLocation || "").trim();
  if (discordLocation) {
    args.push("--discord-location", discordLocation);
  }
  if (payload.dev) {
    args.push("--dev");
  }
  if (!payload.build) {
    args.push("--no-build");
  }
  if (!payload.inject) {
    args.push("--no-inject");
  }
  if (payload.dryRun) {
    args.push("--dry-run");
  }

  if (payload.installMode === "always") {
    args.push("--install");
  } else if (payload.installMode === "never") {
    args.push("--no-install");
  }

  return args;
}

async function browseFolder(response) {
  if (process.platform !== "win32") {
    sendJson(response, 400, { error: "Folder browsing is currently available on Windows." });
    return;
  }

  const script = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
    "$dialog.Description = 'Select folder'",
    "$dialog.ShowNewFolderButton = $true",
    "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {",
    "  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "  Write-Output $dialog.SelectedPath",
    "}"
  ].join("; ");

  const path = await new Promise((resolvePromise, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: false },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
          return;
        }
        resolvePromise(stdout.trim());
      }
    );
  });

  sendJson(response, 200, { path });
}

async function serveStatic(pathname, response) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const target = normalize(join(publicDir, safePath));
  const relativeTarget = relative(publicDir, target);

  if (relativeTarget.startsWith("..") || relativeTarget === "" || !existsSync(target)) {
    sendJson(response, 404, { error: "Not found" });
    return;
  }

  response.writeHead(200, {
    "Content-Type": contentType(target)
  });
  createReadStream(target).pipe(response);
}

function contentType(path) {
  switch (extname(path)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function sendJson(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(data));
}

function quoteArg(arg) {
  return /\s/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function openBrowser(url) {
  if (process.env.EUPI_NO_OPEN === "1") {
    return;
  }

  const command = process.platform === "win32"
    ? ["cmd.exe", ["/c", "start", "", url]]
    : process.platform === "darwin"
      ? ["open", [url]]
      : ["xdg-open", [url]];

  const child = spawn(command[0], command[1], {
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  child.unref();
}
