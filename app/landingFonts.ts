import { Anton, Geist_Mono, Gloock, Pixelify_Sans } from "next/font/google";

// Each face belongs to one direction on the landing canvas. None is preloaded,
// so the first paint only waits on Bricolage from the root layout.
const poster = Anton({ variable: "--font-poster", weight: "400", subsets: ["latin"], preload: false });
const serif = Gloock({ variable: "--font-serif-display", weight: "400", subsets: ["latin"], preload: false });
const mono = Geist_Mono({ variable: "--font-terminal", subsets: ["latin"], preload: false });
const pixel = Pixelify_Sans({ variable: "--font-pixel", subsets: ["latin"], preload: false });

export const LANDING_FONT_VARIABLES = [poster, serif, mono, pixel]
  .map((font) => font.variable)
  .join(" ");
