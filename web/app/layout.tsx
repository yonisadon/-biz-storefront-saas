import type { Metadata } from "next";
import "./globals.css";
import GlobalAccessibilityToolbar from "@/components/GlobalAccessibilityToolbar";
import PlatformLanguageProvider from "@/components/PlatformLanguageProvider";

export const metadata: Metadata = {
  title: "BTime — נוכחות דיגיטלית וניהול פשוט לעסק",
  description: "אתר עסקי, הצגת מוצרים ושירותים, פניות וניהול תורים — במקום אחד.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/btime-icon.svg", shortcut: "/btime-icon.svg" },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="he" dir="rtl">
      <body><PlatformLanguageProvider>{children}<GlobalAccessibilityToolbar /></PlatformLanguageProvider></body>
    </html>
  );
}
