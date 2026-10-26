import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CreatorDesk · 红人营销工作台",
  description: "团队共享达人档案、项目合作与沟通跟进。",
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
