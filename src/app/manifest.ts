import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Taro — Volunteer events, made friendly",
    short_name: "Taro",
    description:
      "Publish volunteer shifts, welcome neighbors, and run friendly mobile check-in for local campaigns.",
    start_url: "/",
    display: "standalone",
    background_color: "#F7F5FA",
    theme_color: "#472F70",
    icons: [
      {
        src: "/brand/taro-icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/brand/taro-icon-512.png",
        sizes: "512x512",
        type: "image/png",
      },
      {
        src: "/brand/taro-maskable-icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
