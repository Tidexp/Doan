import type { Metadata } from "next";
import { Archivo, Geist_Mono, Tinos } from "next/font/google";
import { AuthSessionProvider } from "@/components/providers";
import { APPLY_THEME } from "@/lib/theme";
import "./globals.css";

const ui = Archivo({
  variable: "--font-ui",
  subsets: ["latin", "latin-ext", "vietnamese"],
  axes: ["wdth"],
});

/** For the text of documents: the shapes and widths of Times New Roman, which offices write in. */
const documentText = Tinos({
  variable: "--font-document",
  subsets: ["latin", "latin-ext", "vietnamese"],
  weight: ["400", "700"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "Knowledge OS", template: "%s | Knowledge OS" },
  description: "Hỏi đáp trên tài liệu nội bộ của công ty, có dẫn nguồn",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi" suppressHydrationWarning>
      <head>
        {/* Before the first paint, or a dark page flashes white. */}
        <script dangerouslySetInnerHTML={{ __html: APPLY_THEME }} />
      </head>
      <body
        className={`${ui.variable} ${documentText.variable} ${geistMono.variable} antialiased`}
      >
        <AuthSessionProvider>{children}</AuthSessionProvider>
      </body>
    </html>
  );
}
