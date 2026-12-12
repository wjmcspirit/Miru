import type { CapacitorConfig } from "@capacitor/cli"

const config: CapacitorConfig = {
  // The TUVO app keeps the existing package ID: it is what the installed television app
  // already runs under, so a release updates that app instead of installing a second one.
  appId: "app.miru.tv",
  appName: "TUVO",
  webDir: "dist",
  android: {
    allowMixedContent: true,
    // TUVO's shell is midnight navy: painting the WebView the same colour removes the white
    // flash the WebView shows while the first page loads.
    backgroundColor: "#0B0F19",
  },
  server: {
    androidScheme: "http",
    cleartext: true,
  },
}

export default config
