import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CreatorDesk · 红人营销工作台",
  description: "连接聚星，发现适合项目的创作者。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
