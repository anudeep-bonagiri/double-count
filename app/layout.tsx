import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Double Count",
  description: "The small table that proves your SQL query counts the same order twice.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
