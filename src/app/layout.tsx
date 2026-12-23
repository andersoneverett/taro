import type { Metadata, Viewport } from "next";
import { Baloo_2, Nunito } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";

const baloo2 = Baloo_2({
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  variable: "--font-baloo-2",
  display: "swap",
});

const nunito = Nunito({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-nunito",
  display: "swap",
});

const DEFAULT_TITLE = "Taro — Campaign tools with roots";
const DEFAULT_DESCRIPTION =
  "Campaign tools with roots — volunteer shifts, supporter organizing, and field operations for local campaigns.";

function resolveMetadataBase(): URL {
  const raw = process.env.APP_BASE_URL?.trim();
  if (raw) {
    try {
      return new URL(raw);
    } catch {
      // Fall back to localhost when APP_BASE_URL is unset or malformed at build time.
    }
  }
  return new URL("http://localhost:3000");
}

export const viewport: Viewport = {
  themeColor: "#5B3E8C",
  // Taro is intentionally light-only; declare light color-scheme explicitly.
  colorScheme: "light",
};

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: {
    default: DEFAULT_TITLE,
    template: "%s — Taro",
  },
  description: DEFAULT_DESCRIPTION,
  applicationName: "Taro",
  manifest: "/site.webmanifest",
  icons: {
    icon: [
      { url: "/brand/taro-app-icon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "any" },
    ],
    apple: [
      {
        url: "/icons/taro-icon-180x180.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  },
  openGraph: {
    type: "website",
    siteName: "Taro",
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    images: [
      {
        url: "/brand/taro-og-image-1200x630.png",
        width: 1200,
        height: 630,
        alt: DEFAULT_TITLE,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    images: ["/brand/taro-og-image-1200x630.png"],
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Opt into per-request rendering so Next.js attaches the proxy-generated CSP nonce.
  await headers();
  return (
    <html lang="en" className={`${baloo2.variable} ${nunito.variable}`}>
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
