import { Navigation } from "@/components/navigation";
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "VelocityX | Spot Trading",
  description: "VelocityX Exchange spot trading terminal preview.",
  icons: { icon: "/velocityx.svg" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body><Navigation>{children}</Navigation></body></html>;
}
