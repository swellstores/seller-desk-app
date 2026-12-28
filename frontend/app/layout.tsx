import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

export const metadata: Metadata = {
  title: "Marketplace",
  description: "Approve sellers, review their listings and see what each one is due",
};

// Swell serves the dashboard's look on every app's own address: its colors as --swell-dashboard-* variables here, and
// the kit's settings in components/admin/kit.ts
const LOOK = "/.swell/ui/v1/dashboard";

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const scheme = (await headers()).get("Swell-Dashboard-Scheme") === "dark" ? "dark" : "light";
  return (
    <html lang="en" data-theme={scheme} suppressHydrationWarning>
      <head>
        <link rel="stylesheet" href={`${LOOK}.css`} />
        <link id="swell-look" rel="modulepreload" href={`${LOOK}.js`} />
      </head>
      <body>{children}</body>
    </html>
  );
}
