import type { Metadata, Viewport } from "next";
import { Baloo_2, Nunito } from "next/font/google";
import "./globals.css";

const baloo = Baloo_2({
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  variable: "--font-baloo",
  display: "swap",
});

const nunito = Nunito({
  subsets: ["latin"],
  weight: ["400", "600", "700", "800"],
  variable: "--font-nunito",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_BASE_URL ?? "http://localhost:3000"),
  applicationName: "Taro",
  title: {
    default: "Taro — Volunteer events, made friendly",
    template: "%s | Taro",
  },
  description:
    "Publish volunteer shifts, welcome neighbors with accountless RSVPs, and run friendly mobile check-in for local and down-ballot campaigns.",
  keywords: [
    "Taro",
    "Powered by Taro",
    "volunteer events",
    "campaign shifts",
    "local campaigns",
    "down-ballot campaigns",
  ],
  icons: {
    icon: [
      { url: "/brand/favicon.ico", sizes: "any" },
      { url: "/brand/taro-app-icon.svg", type: "image/svg+xml" },
      { url: "/brand/taro-icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/brand/taro-icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
  manifest: "/manifest.webmanifest",
  openGraph: {
    title: "Taro — Volunteer events, made friendly",
    description:
      "Publish shifts, welcome neighbors, and run friendly mobile check-in for local campaigns.",
    siteName: "Taro",
    type: "website",
    images: [
      {
        url: "/brand/taro-og.png",
        width: 1200,
        height: 630,
        alt: "Taro bubble-tea cup logo with the words Volunteer events, made friendly.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Taro — Volunteer events, made friendly",
    description:
      "Publish shifts, welcome neighbors, and run friendly mobile check-in for local campaigns.",
    images: ["/brand/taro-og.png"],
  },
};

export const viewport: Viewport = {
  themeColor: "#472F70",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${baloo.variable} ${nunito.variable}`}>
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
