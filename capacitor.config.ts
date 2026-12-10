import type { CapacitorConfig } from "@capacitor/cli"

const config: CapacitorConfig = {
  // Keep the ID that the installed phone and TV apps already use, so this build updates them.
  appId: "app.mirufin.tv",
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
