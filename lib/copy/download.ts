import type { Lang } from "@/components/LanguageProvider";

export const downloadCopy = {
  en: {
    logoAlt: "Aksara Kala",
    line: "Pick up the pen. Java is waiting.",
    windows: "Download for Windows",
    mac: "Download for macOS",
    macZip: "macOS universal (.zip)",
    releases: "All releases",
    source: "Source on GitHub",
    footTitle: "Aksara Kala — The Script of Time",
    footEngine: "Built with Godot",
    footFonts: "Fonts under the SIL Open Font License",
  },
  id: {
    logoAlt: "Aksara Kala",
    line: "Ambil penamu. Jawa menanti.",
    windows: "Unduh untuk Windows",
    mac: "Unduh untuk macOS",
    macZip: "macOS universal (.zip)",
    releases: "Semua rilis",
    source: "Kode sumber di GitHub",
    footTitle: "Aksara Kala — The Script of Time",
    footEngine: "Dibuat dengan Godot",
    footFonts: "Fon berlisensi SIL Open Font License",
  },
} satisfies Record<Lang, unknown>;

export function formatReleaseFacts(lang: Lang, version: string | null): string {
  if (lang === "id") {
    return version
      ? `Gratis · ${version} · Windows & macOS`
      : "Gratis · Windows & macOS";
  }
  return version
    ? `Free · ${version} · Windows & macOS`
    : "Free · Windows & macOS";
}

export function formatWindowsMeta(sizeMb: number | null): string {
  return sizeMb != null ? `.exe · ~${sizeMb} MB` : ".exe";
}

export function formatMacMeta(sizeMb: number | null): string {
  return sizeMb != null ? `Apple Silicon · .dmg · ~${sizeMb} MB` : "Apple Silicon · .dmg";
}
