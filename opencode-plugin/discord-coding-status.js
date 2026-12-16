// Discord Coding Status presence for OpenCode.
//
// Reports the active OpenCode session to the local discord-coding-status daemon
// through its generic `hook` command, so Discord Rich Presence shows the session
// with activity and model context. Process detection in the daemon remains the
// fallback when this plugin is not loaded.
//
// Install: place in ~/.config/opencode/plugins/ (global) or .opencode/plugins/
// (project), then restart OpenCode. The daemon must be running with built-in
// OpenCode support.
import { spawn } from "node:child_process"
import { statSync } from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

const TOOL = "opencode"
const SURFACE = "cli"
const HOOK_TIMEOUT_MS = 10_000
const THROTTLE_MS = 1_500

function installedCliCandidates() {
  const home = os.homedir()
  if (process.platform === "darwin") {
    return [
      path.join(home, "Library", "Application Support", "discord-coding-status", "app", "dist", "cli.js"),
    ]
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local")
    return [path.join(localAppData, "discord-coding-status", "app", "dist", "cli.js")]
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, ".config")
  return [path.join(xdg, "discord-coding-status", "app", "dist", "cli.js")]
}

function resolveHookInvocation() {
  const override = process.env.DISCORD_CODING_STATUS_BIN?.trim()
  if (override) {
    return { command: override, args: [] }
  }
  const script = installedCliCandidates().find((file) => {
    try {
      return statSync(file).isFile()
    } catch {
      return false
    }
  })
  if (!script) {
    return { command: "discord-coding-status", args: [] }
  }
  const runtime = resolveJavascriptRuntime()
  if (!runtime) {
    // No JS runtime on PATH; fall through to the bare command.
    return { command: "discord-coding-status", args: [] }
  }
  return { command: runtime, args: [script] }
}

function resolveJavascriptRuntime() {
  const self = process.execPath || ""
  const selfName = path.basename(self).toLowerCase()
  if (/^(node|bun)(\.[a-z0-9]+)?$/.test(selfName)) {
    return self
  }
  return findOnPath(["bun", "node", "deno"])
}

function findOnPath(names) {
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean)
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name)
      try {
        if (statSync(candidate).isFile()) {
          return candidate
        }
      } catch {
        // Try the next candidate.
      }
    }
  }
  return undefined
}

let lastSignature = ""
let lastReportedAt = 0

function report(client, session) {
  const invocation = resolveHookInvocation()
  if (!invocation) {
    log(client, "warn", "no hook CLI available; process detection only")
    return
  }
  const args = [
    ...invocation.args,
    "hook",
    "--tool", TOOL,
    "--surface", SURFACE,
    "--status", session.status || "active",
    "--session-id", session.sessionId || `opencode:cli:${session.cwd || process.cwd()}`,
    "--cwd", session.cwd || process.cwd(),
  ]
  if (session.model) {
    args.push("--model", session.model)
  }
  if (session.activity) {
    args.push("--activity", session.activity)
  }

  const signature = args.join("\u0000")
  const now = Date.now()
  if (signature === lastSignature && now - lastReportedAt < THROTTLE_MS) {
    return
  }
  lastSignature = signature
  lastReportedAt = now

  log(client, "debug", "reporting presence", { status: session.status, sessionId: session.sessionId || null, model: session.model || null })

  const child = spawn(invocation.command, args, {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  })
  const timeout = setTimeout(() => child.kill(), HOOK_TIMEOUT_MS)
  child.on("error", (error) => {
    clearTimeout(timeout)
    log(client, "error", `hook spawn failed: ${error?.message || String(error)}`)
  })
  child.on("close", (code) => {
    clearTimeout(timeout)
    if (code !== 0) {
      log(client, "warn", `hook exited with code ${code} (interpreter=${invocation.command})`)
    }
  })
}

function log(client, level, message, extra) {
  try {
    if (typeof client?.app?.log === "function") {
      void client.app.log({ body: { service: "discord-coding-status", level, message, extra: extra || {} } })
    }
  } catch {
    // Logging must never break the plugin.
  }
  if (level === "error" || level === "warn") {
    try {
      console.error(`[discord-coding-status] ${level}: ${message}`)
    } catch {
      // Best effort.
    }
  }
  if (process.env.DISCORD_CODING_STATUS_OPENCODE_DEBUG === "1") {
    try {
      console.log(`[discord-coding-status] ${level}: ${message} ${JSON.stringify(extra || {})}`)
    } catch {
      // Best effort.
    }
  }
}

function sessionIdFromEvent(event) {
  const props = event.properties || event.data || {}
  const info = props.info || props.session || {}
  return props.sessionID || props.sessionId || info.id || info.sessionID || undefined
}

export default {
  id: "discord-coding-status",
  async setup(ctx) {
    const client = ctx
    const directory = ctx.location?.directory || process.cwd()
    const sessionModels = new Map()

    function rememberModel(sessionID, model) {
      if (!sessionID || !model) return
      if (model.providerID || model.modelID) {
        sessionModels.set(sessionID, model.providerID && model.modelID ? `${model.providerID}/${model.modelID}` : (model.modelID || model.providerID))
      } else if (model.id) {
        sessionModels.set(sessionID, model.providerID ? `${model.providerID}/${model.id}` : String(model.id))
      } else {
        sessionModels.set(sessionID, String(model))
      }
    }

    function modelLabel(model) {
      if (!model) return undefined
      if (typeof model === "string") return model
      if (model.providerID && (model.modelID || model.id)) return `${model.providerID}/${model.modelID || model.id}`
      return model.modelID || model.id || String(model)
    }

    async function currentModel(sessionID) {
      const known = sessionModels.get(sessionID)
      if (known) {
        return known
      }
      try {
        if (typeof client.session?.get === "function" && sessionID) {
          const result = await client.session.get({ sessionID })
          const info = result?.data || result
          const model = info?.model
          if (model) return modelLabel(model)
        }
      } catch {
        // Fall through to config lookup.
      }
      try {
        if (typeof client.config?.get === "function") {
          const result = await client.config.get({})
          const configModel = result?.data?.model ?? result?.model
          if (configModel) return modelLabel(configModel)
        }
      } catch (error) {
        log(client, "warn", `config.get failed: ${error?.message || String(error)}`)
      }
      return undefined
    }

    async function reportWithModel(session) {
      report(client, session)
      const model = await currentModel(session.sessionId)
      if (model && model !== session.model) {
        report(client, { ...session, model })
      }
    }

    log(client, "info", "Discord Coding Status plugin initialized")

    const controller = new AbortController()
    const consumeEvents = async () => {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        if (controller.signal.aborted) break
        try {
          if (!event?.type) continue
          log(client, "debug", `event received: ${event.type}`)
          if (event.type === "session.created") {
            await reportWithModel({
              sessionId: sessionIdFromEvent(event),
              cwd: directory,
              status: "running",
            })
          } else if (
            event.type === "session.idle" ||
            event.type === "session.execution.succeeded" ||
            event.type === "session.execution.interrupted"
          ) {
            await reportWithModel({
              sessionId: sessionIdFromEvent(event),
              cwd: directory,
              status: "waiting_input",
            })
          } else if (event.type === "session.execution.failed" || event.type === "session.error") {
            await reportWithModel({
              sessionId: sessionIdFromEvent(event),
              cwd: directory,
              status: "error",
            })
          }
        } catch (error) {
          log(client, "error", `event handler failed: ${error?.message || String(error)}`)
        }
      }
    }
    const consuming = consumeEvents().catch((error) => {
      if (!controller.signal.aborted) {
        log(client, "error", `event subscription failed: ${error?.message || String(error)}`)
      }
    })

    if (typeof ctx.tool?.hook === "function") {
      try {
        await ctx.tool.hook("execute.before", async (event) => {
          try {
            const tool = event?.tool || event?.name || "tool"
            const sessionID = event?.sessionID || event?.sessionId
            log(client, "debug", `tool.execute.before: ${tool}`)
            await reportWithModel({
              sessionId: sessionID,
              cwd: directory,
              status: "running",
              activity: `Running ${tool}`,
            })
          } catch (error) {
            log(client, "error", `tool hook failed: ${error?.message || String(error)}`)
          }
        })
      } catch (error) {
        log(client, "warn", `failed to register tool hook: ${error?.message || String(error)}`)
      }
    }

    if (typeof ctx.session?.hook === "function") {
      try {
        await ctx.session.hook("prompt", async (event) => {
          try {
            const sessionID = event?.sessionID || event?.sessionId
            await reportWithModel({
              sessionId: sessionID,
              cwd: directory,
              status: "running",
            })
          } catch (error) {
            log(client, "error", `prompt hook failed: ${error?.message || String(error)}`)
          }
        })
      } catch (error) {
        log(client, "warn", `failed to register prompt hook: ${error?.message || String(error)}`)
      }

      try {
        await ctx.session.hook("model.request", async (event) => {
          try {
            const sessionID = event?.sessionID || event?.sessionId
            const model = event?.model
            if (!sessionID || !model) return
            rememberModel(sessionID, model)
            log(client, "debug", "captured session model", { sessionID, model: modelLabel(model) })
            await reportWithModel({
              sessionId: sessionID,
              cwd: directory,
              status: "running",
            })
          } catch (error) {
            log(client, "error", `model.request hook failed: ${error?.message || String(error)}`)
          }
        })
      } catch (error) {
        log(client, "warn", `failed to register model.request hook: ${error?.message || String(error)}`)
      }
    }

    return () => {
      controller.abort()
      void consuming
    }
  },
}