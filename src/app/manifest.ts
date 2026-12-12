import type { MetadataRoute } from "next";

/**
 * "Add to Home Screen": the family tree opens as its own full-screen app,
 * without the browser's address bar. No offline support (no service worker).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Big Fat Family Tree",
    short_name: "Big Fat Family",
    description: "Our family tree, stories and photos in one friendly place, for every generation.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#FBF7F4",
    theme_color: "#FFFFFF",
    icons: [
      { src: "/icon.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png", purpose: "any" },
    ],
  };
}
