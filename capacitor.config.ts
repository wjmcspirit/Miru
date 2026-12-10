import type { CapacitorConfig } from "@capacitor/cli"

const config: CapacitorConfig = {
  // The Miru ID: it is what the installed television app already runs under, so a release
  // updates that app instead of installing a second one beside it.
  appId: "app.miru.tv",
  appName: "Miru",
  webDir: "dist",
  android: {
    allowMixedContent: true,
    // Miru's shell is dark: painting the WebView black removes the white flash the
    // WebView shows while the first page loads.
    backgroundColor: "#000000",
  },
  server: {
    androidScheme: "http",
    cleartext: true,
  },
}

export default config
