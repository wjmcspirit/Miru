/**
 * The quality a transcode may use.
 *
 * The server has one source file, so these are ceilings, not separate renditions: Auto lets the
 * server send the source directly when this player can take it, and a lower value caps the
 * transcode it builds. The Settings page and the player menu read the same list so a choice made
 * in one place is named the same way in the other.
 */
export interface QualityChoice {
  value: number
  label: string
}

/** The server's default ceiling. Auto in the player menu. */
export const AUTO_BITRATE = 80_000_000

export const QUALITY_CHOICES: QualityChoice[] = [
  { value: AUTO_BITRATE, label: "Auto" },
  { value: 120_000_000, label: "120 Mbps" },
  { value: 40_000_000, label: "40 Mbps" },
  { value: 20_000_000, label: "20 Mbps" },
  { value: 12_000_000, label: "12 Mbps" },
  { value: 8_000_000, label: "8 Mbps" },
  { value: 4_000_000, label: "4 Mbps" },
]

export function qualityName(bits: number): string {
  return bits === AUTO_BITRATE ? "Auto" : `${Math.round(bits / 1_000_000)} Mbps`
}
