import type { ReactNode } from "react";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/700.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/600.css";
import "./globals.css";

export const metadata = {
  title: "Double Count",
  description: "The small table that proves your SQL query counts the same order twice.",
};
export const viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#D3E4CD" },
    { media: "(prefers-color-scheme: dark)", color: "#111C16" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
