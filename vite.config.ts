import { defineConfig, type PreviewServer, type ViteDevServer } from "vite"
import react from "@vitejs/plugin-react"
import { discoveryRoute } from "./server/discover"
import { jellyfinProxy } from "./server/proxy"

function attach(server: ViteDevServer | PreviewServer) {
  server.middlewares.use(discoveryRoute)
  server.middlewares.use(jellyfinProxy)
}

/** Changes with every build, so the artwork a build ships is never answered from an old cache. */
const buildId = Date.now().toString(36)

export default defineConfig({
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
  },
  plugins: [
    {
      name: "miru-jellyfin",
      configureServer: attach,
      configurePreviewServer: attach,
    },
    {
      // The boot splash is plain HTML, outside the bundle, so its logo URL is stamped here.
      name: "miru-build-id",
      transformIndexHtml: (html) => html.replaceAll("__BUILD_ID__", buildId),
    },
    react(),
  ],
  server: {
    host: "127.0.0.1",
    port: 8095,
    strictPort: true,
    open: true,
    watch: {
      ignored: ["**/*.apk"],
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 8095,
    strictPort: true,
  },
})
