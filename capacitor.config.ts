import type { CapacitorConfig } from "@capacitor/cli"

const config: CapacitorConfig = {
  // The package ID is the one Android updates in place. It follows the app's name and must not
  // change again, or a release would install a second app instead of updating the first.
  appId: "app.tuvo.tv",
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
