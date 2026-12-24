import type { ReactNode } from "react";
import "@fontsource/saira-stencil-one/latin-400.css";
import "@fontsource-variable/sometype-mono/wght.css";
import "@fontsource-variable/saira/wght.css";
import "./globals.css";

export const metadata = {
  title: "Double Count",
  metadataBase: new URL("https://anudeepb.tech"),
  description: "The small table that proves your SQL query counts the same order twice.",
};
export const viewport = {
  themeColor: "#1E46C8",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
