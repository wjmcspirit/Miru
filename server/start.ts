import "./legacyEnv"
import { promises as fs } from "node:fs"
import net from "node:net"
import path from "node:path"
import { createMediaServer, type MediaServer } from "./mediaServer"
import { createLibraryWatch, type LibraryWatch } from "./libraryWatch"
import {
  adoptLegacyHome,
  candidatePorts,
  dataDir,
  freshConfig,
  hasPassword,
  homeDir,
  loadConfig,
  passwordMatches,
  serverAddresses,
  saveConfig,
  type TuvoConfig,
} from "./config"

/**
 * Starts an installed Tuvo server: its own settings file, its own folder list, its own account.
 * A server that has not been set up yet still starts, so the setup page can be opened and the
 * folders chosen from it.
 *
 * Both ways of running the server come through here - `node mediaServer.mjs` from the source tree
 * and the single-file Windows build - so the two cannot drift apart.
 */

export interface StartOptions {
  /** The built web app to serve. Defaults to `dist` beside the working directory. */
  webDir?: string
  /** The file Windows starts at sign-in, which the dashboard's startup switch points at. */
  launcher?: string
}

export async function startServer(options: StartOptions = {}): Promise<void> {
  await adoptLegacyHome()
  await fs.mkdir(homeDir(), { recursive: true })
  const loaded = await loadConfig()
  const state: { config: TuvoConfig } = { config: loaded ?? freshConfig() }
  if (!loaded) await saveConfig(state.config)

  const fromEnvironment = (process.env.TUVO_LIBRARY || "")
    .split(/[;,]/)
    .map((value) => value.trim())
    .filter(Boolean)
  const configuredPort = Number(process.env.TUVO_PORT) || state.config.port
  const ports = process.env.TUVO_PORT
    ? [configuredPort, ...candidatePorts(state.config).filter((port) => port !== configuredPort)]
    : candidatePorts(state.config)

  // Asking the operating system for a port is not enough on Windows: a second socket can bind
  // 0.0.0.0 next to a running server and take over the loopback address while staying invisible
  // to the network, which would leave a television unable to reach this server at all. Connecting
  // first sees the other program for what it is.
  const answered = (port: number) =>
    new Promise<boolean>((resolve) => {
      const socket = net.connect({ port, host: "127.0.0.1" })
      const done = (value: boolean) => {
        socket.removeAllListeners()
        socket.destroy()
        resolve(value)
      }
      socket.setTimeout(400, () => done(false))
      socket.once("connect", () => done(true))
      socket.once("error", () => done(false))
    })

  let started: MediaServer | null = null
  let libraryWatch: LibraryWatch | null = null
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    libraryWatch?.close()
    void started?.close().then(() => process.exit(0))
  }
  for (const port of ports) {
    if (await answered(port)) {
      console.log(`Port ${port} is already used by something else, trying another.`)
      continue
    }
    try {
      started = await createMediaServer({
        port,
        host: state.config.host,
        roots: fromEnvironment.length > 0 ? fromEnvironment : state.config.folders,
        cacheDir: dataDir(),
        serverName: state.config.serverName,
        userName: state.config.userName,
        webDir: options.webDir ?? path.join(process.cwd(), "dist"),
        launcher: options.launcher,
        deferScan: true,
        discovery: process.env.TUVO_DISCOVERY !== "0",
        log: (message) => console.log(message),
        requestShutdown: () => setTimeout(stop, 250),
        store: {
          config: () => state.config,
          save: async (next) => {
            state.config = next
            await saveConfig(next)
            if (next.folders) libraryWatch?.setRoots(next.folders)
          },
        },
        verifyPassword: (given) => passwordMatches(state.config, given),
      })
      break
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EADDRINUSE") throw error
      console.log(`Port ${port} is already used by something else, trying another.`)
    }
  }

  if (!started) {
    console.error("Every port from 8096 to 8100 is taken. Close whatever is using them and start again.")
    process.exit(1)
  }

  libraryWatch = createLibraryWatch(
    async () => {
      if (!started) return
      console.log("Media folders changed; refreshing the library.")
      await started.rescan()
      console.log(`Library ready: ${started.stats().items} titles.`)
    },
    (message) => console.log(message),
  )
  libraryWatch.setRoots(fromEnvironment.length > 0 ? fromEnvironment : state.config.folders)

  if (started.port !== state.config.port) {
    state.config = { ...state.config, port: started.port }
    await saveConfig(state.config)
  }

  // Read from the socket rather than the settings: a host configured as 0.0.0.0 that ended up on
  // 127.0.0.1 must not be announced as reachable, and one pinned to an interface announces only it.
  const { localUrl, network } = serverAddresses(started.host, started.port)
  console.log(`${state.config.serverName} is running at ${localUrl}`)
  for (const address of network) console.log(`  on your network: ${address}`)
  if (network.length === 0) console.log("  only this computer can reach it: the socket is bound to a loopback address.")
  if (!state.config.setupComplete) console.log(`Finish setup at ${localUrl}/setup`)
  else console.log(`Dashboard: ${localUrl}/admin   App: ${localUrl}/`)
  if (state.config.folders.length > 0) console.log(`Folders: ${state.config.folders.join(", ")}`)
  if (!hasPassword(state.config) && network.length > 0) console.log("No password is set: anyone on your network can watch. Set one in the dashboard.")

  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)

  // A television that starts while the first scan is still running would find an empty home page,
  // so the tray app shows the scan in the dashboard and the logs say how far it got.
  void started.rescan().then(() => console.log(`Library ready: ${started?.stats().items ?? 0} titles.`))
}
