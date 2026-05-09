const form = document.querySelector("#injectForm");
const logOutput = document.querySelector("#logOutput");
const runButton = document.querySelector("#runButton");
const clearLog = document.querySelector("#clearLog");
const statusPill = document.querySelector("#statusPill");
const detectDiscordButton = document.querySelector("#detectDiscord");
const discordLocation = document.querySelector("#discordLocation");
const equicordModeCopy = document.querySelector("#equicordModeCopy");
const existingEquicordField = document.querySelector("#existingEquicordField");

const equicordModeText = {
  auto: "Uses C:\\Documents\\Equicord, cloning it there if needed.",
  existing: "Use a local Equicord source checkout you already have."
};

const iconsReady = () => {
  if (window.lucide) {
    window.lucide.createIcons();
  }
};

window.addEventListener("load", iconsReady);
window.addEventListener("load", () => detectDiscordPath({ fill: false }));

for (const button of document.querySelectorAll("[data-browse-target]")) {
  button.addEventListener("click", async () => {
    const target = document.querySelector(`#${button.dataset.browseTarget}`);
    const path = await browseFolder();
    if (path && target) {
      target.value = path;
    }
  });
}

for (const button of document.querySelectorAll("[data-browse-append]")) {
  button.addEventListener("click", async () => {
    const target = document.querySelector(`#${button.dataset.browseAppend}`);
    const path = await browseFolder();
    if (!path || !target) {
      return;
    }
    target.value = target.value.trim()
      ? `${target.value.trim()}\n${path}`
      : path;
  });
}

for (const branch of document.querySelectorAll("input[name='discordBranch']")) {
  branch.addEventListener("change", () => detectDiscordPath({ fill: !discordLocation.value.trim() }));
}

for (const mode of document.querySelectorAll("input[name='equicordMode']")) {
  mode.addEventListener("change", updateEquicordMode);
}

detectDiscordButton.addEventListener("click", () => detectDiscordPath({ fill: true }));
updateEquicordMode();

clearLog.addEventListener("click", () => {
  logOutput.textContent = "Waiting for a run...";
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const payload = formPayload();
  if (!payload.sources.trim()) {
    logOutput.textContent = "";
    appendLog("Add at least one GitHub URL or local plugin folder before running.");
    setStatus("failed", "Missing source");
    return;
  }

  setRunning(true);
  logOutput.textContent = "";
  appendLog("Starting injector job...");
  appendLog("Creating background job...");

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const response = await fetch("/api/jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timeout);

    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Unable to start job.");
    }

    appendLog(`Job created: ${result.id}`);
    streamLogs(result.id);
  } catch (error) {
    const message = error.name === "AbortError"
      ? "The UI could not create the job within 15 seconds. Refresh the page and try again."
      : error.message;
    appendLog(`Error: ${message}`);
    setStatus("failed", "Failed");
    setRunning(false);
  }
});

function formPayload() {
  const formData = new FormData(form);
  const equicordMode = String(formData.get("equicordMode") || "auto");

  return {
    sources: String(formData.get("sources") || ""),
    equicordPath: equicordMode === "existing" ? String(formData.get("equicordPath") || "") : "",
    cloneInto: "",
    discordLocation: String(formData.get("discordLocation") || ""),
    discordBranch: String(formData.get("discordBranch") || "auto"),
    installMode: String(formData.get("installMode") || "auto"),
    build: formData.has("build"),
    inject: formData.has("inject"),
    dev: formData.has("dev"),
    dryRun: formData.has("dryRun")
  };
}

function updateEquicordMode() {
  const mode = document.querySelector("input[name='equicordMode']:checked")?.value || "auto";
  existingEquicordField.hidden = mode !== "existing";
  equicordModeCopy.textContent = equicordModeText[mode];
}

function streamLogs(id) {
  const events = new EventSource(`/api/jobs/${id}/events`);

  events.addEventListener("log", (event) => {
    const payload = JSON.parse(event.data);
    appendLog(payload.text);
  });

  events.addEventListener("done", (event) => {
    const payload = JSON.parse(event.data);
    const failed = payload.status !== "completed";
    setStatus(failed ? "failed" : "ready", failed ? "Failed" : "Done");
    setRunning(false);
    events.close();
  });

  events.onerror = () => {
    appendLog("Log stream disconnected.");
    setStatus("failed", "Disconnected");
    setRunning(false);
    events.close();
  };
}

function appendLog(line) {
  const prefix = logOutput.textContent ? "\n" : "";
  logOutput.textContent += `${prefix}${line}`;
  logOutput.scrollTop = logOutput.scrollHeight;
}

function setRunning(running) {
  runButton.disabled = running;
  if (running) {
    setStatus("running", "Running");
  }
}

function setStatus(kind, text) {
  statusPill.className = `status-pill ${kind}`;
  statusPill.innerHTML = `<i data-lucide="${kind === "failed" ? "circle-x" : kind === "running" ? "loader-2" : "circle-dot"}"></i>${text}`;
  iconsReady();
}

async function browseFolder() {
  try {
    const response = await fetch("/api/browse", { method: "POST" });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Browse failed.");
    }
    return result.path;
  } catch (error) {
    appendLog(`Browse error: ${error.message}`);
    return "";
  }
}

async function detectDiscordPath({ fill }) {
  const branch = document.querySelector("input[name='discordBranch']:checked")?.value || "auto";

  try {
    const response = await fetch(`/api/discord-installs?branch=${encodeURIComponent(branch)}`);
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Discord detection failed.");
    }

    if (result.selected) {
      discordLocation.placeholder = `Detected ${result.selected.label}: ${result.selected.path}`;
      if (fill) {
        discordLocation.value = result.selected.path;
      }
    } else {
      discordLocation.placeholder = "No Discord install detected";
      if (fill) {
        appendLog("No Discord install was detected automatically.");
      }
    }
  } catch (error) {
    discordLocation.placeholder = "Auto-detection unavailable";
    if (fill) {
      appendLog(`Discord detection error: ${error.message}`);
    }
  }
}
