import type { Metadata } from "next";
import { FastTap } from "@/components/FastTap";
import "./globals.css";

export const metadata: Metadata = {
  title: "Cam Grinder",
  description: "CNC cam grinding machine control",
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col select-none">
        <FastTap />
        {children}
      </body>
    </html>
  );
}
