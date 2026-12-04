import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Enviar una solicitud — TaskMe",
  description: "Comparte lo que necesitas en segundos, sin iniciar sesión.",
  openGraph: {
    title: "Enviar una solicitud — TaskMe",
    description: "Describe lo que necesitas y te responderé en cuanto lo revise.",
  },
};

export default function TicketsPublicLayout({ children }: { children: ReactNode }) {
  return children;
}
