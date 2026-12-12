import { Capacitor, registerPlugin } from "@capacitor/core"
import { brandServerName } from "./brand"

export interface FoundServer {
  name: string
  address: string
  id: string
}

/** What a server says about itself at /System/Info/Public. */
export interface ServerInfo {
  ServerName?: string
  ProductName?: string
  Version?: string
  Id?: string
}

interface DiscoveryPlugin {
  findServers(): Promise<{ servers?: FoundServer[] }>
}

const Discovery = registerPlugin<DiscoveryPlugin>("Discovery")

/** The ports a Miru server listens on: its own, then the spares it falls back to. */
const CANDIDATE_PORTS = [8096, 8097, 8098, 8099]

function timeoutSignal(ms: number) {
  const controller = new AbortController()
  window.setTimeout(() => controller.abort(), ms)
  return controller.signal
}

/**
 * Jellyfin answers the same requests and the same discovery broadcast that Miru does, so a
 * viewer who picks it lands on Jellyfin's sign-in page and their Miru password is refused - which
 * looks exactly like a password that stopped working. Miru only ever serves its own library, so
 * another product's server is never offered or accepted as one of ours.
 */
export function isJellyfin(info: ServerInfo | null | undefined) {
  return /jellyfin/i.test(info?.ProductName || "")
}

/** A Miru server names itself; anything that does not is not this app's server. */
function isMiru(info: ServerInfo) {
  if (isJellyfin(info)) return false
  return !info.ProductName || /miru/i.test(info.ProductName)
}

export async function probeServerInfo(address: string): Promise<ServerInfo | null> {
  try {
    const response = await fetch(`${address.replace(/\/+$/, "")}/System/Info/Public`, {
      cache: "no-store",
      signal: timeoutSignal(2500),
    })
    if (!response.ok) return null
    return (await response.json()) as ServerInfo
  } catch {
    return null
  }
}

/** Checks that a discovered server answers before the TV offers or connects to it. */
export async function probeServer(address: string) {
  return (await probeServerInfo(address)) !== null
}

async function webServers(): Promise<FoundServer[]> {
  try {
    const response = await fetch("/discover", { cache: "no-store", signal: timeoutSignal(5000) })
    if (!response.ok) return []
    const body = (await response.json()) as { servers?: FoundServer[] }
    return body.servers || []
  } catch {
    return []
  }
}

/**
 * A television asks the discovery port who is on the network, but a Jellyfin that is also running
 * holds that port and answers instead, so Miru is never heard from. Every machine that answered is
 * therefore also tried on the ports Miru listens on, which finds Miru beside Jellyfin on the same
 * computer.
 */
async function nativeServers(): Promise<FoundServer[]> {
  let found: FoundServer[] = []
  try {
    found = (await Discovery.findServers()).servers || []
  } catch {
    found = []
  }
  const candidates = new Map<string, FoundServer>()
  const hosts = new Set<string>()
  for (const server of found) {
    const address = server.address.replace(/\/+$/, "")
    candidates.set(address, { ...server, address })
    try {
      hosts.add(new URL(server.address).hostname)
    } catch {
      // Not an address this app can take apart; it is still probed as it came.
    }
  }
  for (const host of hosts) {
    for (const port of CANDIDATE_PORTS) {
      const address = `http://${host}:${port}`
      if (!candidates.has(address)) candidates.set(address, { name: "", address, id: address })
    }
  }
  return [...candidates.values()]
}

/** Keeps only the servers that answer as Miru, with the name each one reports for itself. */
async function keepMiru(candidates: FoundServer[]): Promise<FoundServer[]> {
  const checked = await Promise.all(
    candidates.map(async (candidate) => {
      const info = await probeServerInfo(candidate.address)
      if (!info || !isMiru(info)) return null
      const address = candidate.address.replace(/\/+$/, "")
      const server: FoundServer = {
        name: brandServerName(info.ServerName || candidate.name),
        address,
        id: info.Id || candidate.id || address,
      }
      return server
    }),
  )
  const unique = new Map<string, FoundServer>()
  for (const server of checked) {
    if (server && !unique.has(server.id)) unique.set(server.id, server)
  }
  return [...unique.values()]
}

export async function discoverServers(): Promise<FoundServer[]> {
  const candidates = Capacitor.isNativePlatform() ? await nativeServers() : await webServers()
  return keepMiru(candidates)
}
