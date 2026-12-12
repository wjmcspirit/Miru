/**
 * A phone is the compact portrait layout, or any screen shorter than 500 CSS pixels on its short
 * side. The second test covers a landscape phone. A television is never a phone even when its
 * WebView is only 960 x 540 at density 320; its own layout class is checked first.
 *
 * A phone does not need the artwork screensaver: its own display already turns off when it is left
 * alone, and its settings should not offer a screen that will never appear.
 */
export function isPhoneScreenAt(shortSide: number, phonePortrait: boolean, television: boolean) {
  if (television) return false
  return phonePortrait || shortSide < 500
}

export function isPhoneScreen() {
  if (typeof window === "undefined" || typeof document === "undefined") return false
  const root = document.documentElement.classList
  return isPhoneScreenAt(
    Math.min(window.innerWidth, window.innerHeight),
    root.contains("phone-portrait"),
    root.contains("television"),
  )
}
