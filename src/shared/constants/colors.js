// pbd.router palette — NgeProject Obsidian Monochrome.
// Accent is white #ffffff in dark mode, near-black in light mode (see globals.css).
export const COLORS = {
  primary: {
    DEFAULT: "#ffffff",
    hover: "#f0f2f5",
    light: "#ffffff",
    dark: "#09090b",
  },
  light: {
    bg: "#f7f7f7",
    bgAlt: "#ffffff",
    surface: "#ffffff",
    sidebar: "rgba(255, 255, 255, 0.8)",
    border: "rgba(9, 9, 11, 0.1)",
    textMain: "#09090b",
    textMuted: "#71717a",
  },
  dark: {
    bg: "#07080a",
    bgAlt: "#0c0d10",
    surface: "#111216",
    sidebar: "rgba(12, 13, 16, 0.8)",
    border: "rgba(255, 255, 255, 0.13)",
    textMain: "#ffffff",
    textMuted: "#a1a7b3",
  },
  status: {
    success: "#34C77B",
    successLight: "#DCFCE7",
    successDark: "#166534",
    warning: "#E5A93C",
    warningLight: "#FEF3C7",
    warningDark: "#92400E",
    error: "#EF4444",
    errorLight: "#FEE2E2",
    errorDark: "#991B1B",
    info: "#58A6FF",
    infoLight: "#DBEAFE",
    infoDark: "#1E40AF",
  },
};

export const CSS_VARIABLES = {
  light: {
    "--color-primary": "#09090b",
    "--color-primary-hover": "#27272a",
    "--color-bg": COLORS.light.bg,
    "--color-bg-alt": COLORS.light.bgAlt,
    "--color-surface": COLORS.light.surface,
    "--color-sidebar": COLORS.light.sidebar,
    "--color-border": COLORS.light.border,
    "--color-text-main": COLORS.light.textMain,
    "--color-text-muted": COLORS.light.textMuted,
  },
  dark: {
    "--color-primary": "#ffffff",
    "--color-primary-hover": "#f0f2f5",
    "--color-bg": COLORS.dark.bg,
    "--color-bg-alt": COLORS.dark.bgAlt,
    "--color-surface": COLORS.dark.surface,
    "--color-sidebar": COLORS.dark.sidebar,
    "--color-border": COLORS.dark.border,
    "--color-text-main": COLORS.dark.textMain,
    "--color-text-muted": COLORS.dark.textMuted,
  },
};
