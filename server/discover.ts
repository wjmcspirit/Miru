import dgram from "node:dgram"
import http from "node:http"
import os from "node:os"
import type { IncomingMessage, ServerResponse } from "node:http"

export interface DiscoveredServer {
  name: string
  address: string
  id: string
  /** What the server calls itself; another product answering the same protocol says Jellyfin. */
  product?: string
}

function cleanAddress(input: string) {
  const url = new URL(input)
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/web(\/.*)?$/i, "")
  url.hash = ""
  url.search = ""
  return url.toString().replace(/\/$/, "")
}

function broadcastAddresses() {
  const targets = new Set(["255.255.255.255"])
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      const family = entry.family as string | number
      if ((family !== "IPv4" && family !== 4) || entry.internal) continue
      const ip = entry.address.split(".").map(Number)
      const mask = entry.netmask.split(".").map(Number)
      if (ip.length !== 4 || mask.length !== 4 || ip.some(Number.isNaN) || mask.some(Number.isNaN)) continue
      targets.add(ip.map((part, index) => (part | (mask[index] ^ 255)) & 255).join("."))
    }
  }
  return [...targets]
}

function remember(found: Map<string, DiscoveredServer>, server: DiscoveredServer) {
  const address = cleanAddress(server.address)
  const id = server.id || address
  if (!found.has(id)) found.set(id, { ...server, address, id })
}

/**
 * The ports a server on this machine is looked for on. 8096 is Jellyfin's own default and also the
 * default for Miru's server; 8099 is where Miru's server runs beside a Jellyfin that already
 * holds 8096. `MIRU_PORTS` replaces the list.
 */
function localPorts() {
  const configured = (process.env.MIRU_PORTS || "")
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((port) => Number.isFinite(port) && port > 0)
  return configured.length > 0 ? configured : [8096, 8097, 8098, 8099]
}

/** Asks a server what it is, which is also how another product's server is told apart. */
function probeAddress(address: string): Promise<DiscoveredServer | null> {
  return new Promise((resolve) => {
    const request = http.get(`${address}/System/Info/Public`, { timeout: 800 }, (response) => {
      const chunks: Buffer[] = []
      response.on("data", (chunk: Buffer) => chunks.push(chunk))
      response.on("end", () => {
        try {
          const info = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            ServerName?: string
            ProductName?: string
            Id?: string
          }
          resolve({
            name: info.ServerName || "TUVO SERVER",
            address,
            id: info.Id || address,
            product: info.ProductName || "",
          })
        } catch {
          resolve(null)
        }
      })
    })
    request.on("error", () => resolve(null))
    request.on("timeout", () => {
      request.destroy()
      resolve(null)
    })
  })
}

function probeLocal(port: number) {
  return probeAddress(`http://127.0.0.1:${port}`)
}

function probeNetwork(timeoutMs: number): Promise<DiscoveredServer[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredServer>()
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true })
    let settled = false

    const finish = () => {
      if (settled) return
      settled = true
      try {
        socket.close()
      } catch {
        /* The socket is already closed. */
      }
      resolve([...found.values()])
    }

    const timer = setTimeout(finish, timeoutMs)
    socket.on("error", () => {
      clearTimeout(timer)
      finish()
    })
    socket.on("message", (message) => {
      try {
        const body = JSON.parse(message.toString("utf8")) as { Address?: string; Id?: string; Name?: string }
        if (!body.Address) return
        remember(found, { name: body.Name || "Jellyfin", address: body.Address, id: body.Id || body.Address })
      } catch {
        /* Ignore replies that are not Jellyfin's discovery message. */
      }
    })

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true)
      } catch {
        /* Broadcast may still succeed on this platform. */
      }
      const payload = Buffer.from("Who is JellyfinServer?")
      for (const host of broadcastAddresses()) {
        socket.send(payload, 7359, host, () => {})
      }
    })
  })
}

export async function discoverServers(timeoutMs = 1800) {
  const [local, network] = await Promise.all([
    Promise.all(localPorts().map((port) => probeLocal(port))),
    probeNetwork(timeoutMs),
  ])
  const found = new Map<string, DiscoveredServer>()
  for (const server of local) if (server) remember(found, server)
  for (const server of network) remember(found, server)
  // A broadcast reply carries only a name and an address, so every server found is asked what it
  // is. A Jellyfin that shares the discovery port answers in its place and is never offered as a
  // TUVO server - its sign-in would refuse the TUVO password.
  const verified = await Promise.all(
    [...found.values()].map(async (server) => {
      const info = await probeAddress(server.address)
      if (!info) return null
      if (info.product && !/miru/i.test(info.product)) return null
      return { ...server, name: info.name, product: info.product }
    }),
  )
  const kept: DiscoveredServer[] = []
  for (const server of verified) if (server) kept.push(server)
  return kept
}

export function discoveryRoute(req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) {
  const url = req.url || ""
  if (url !== "/discover" && !url.startsWith("/discover?")) {
    next()
    return
  }
  discoverServers()
    .then((servers) => {
      const body = JSON.stringify({ servers })
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "no-store",
      })
      res.end(body)
    })
    .catch(() => {
      const body = '{"servers":[]}'
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) })
      res.end(body)
    })
}
