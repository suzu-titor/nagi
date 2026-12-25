/** Theme files without a dialog. Development only. */
import { writeTheme } from "../lib/theme";
import type { Handlers } from "./mock-tools";

export const themeHandlers: Handlers = {
  theme_import: () =>
    writeTheme({
      id: "sea-glass",
      name: "Sea glass",
      author: "A friend",
      base: "light",
      colors: {
        chrome: "#d9e5e1",
        sidebar: "#d9e5e1",
        surface: "#f7fbfa",
        field: "#e9f1ee",
        raised: "#ffffff",
        ink: "#15231f",
        accent: "#1f6b5c",
        onAccent: "#ffffff",
        float: "#24332f",
        floatInk: "#eef7f4",
        page: "#eaf3ef",
      },
      backdrop: ["#a9d3c8", "#e3f0ea"],
    }),
  theme_export: () => true,
};
