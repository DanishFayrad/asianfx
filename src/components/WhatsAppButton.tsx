'use client';

import React, { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { FaWhatsapp } from "react-icons/fa";
import { readCachedUser } from "@/lib/userCache";
import "@/styles/whatsapp.css";

// Admins never get the button (their dashboard is also /dashboard) — members and visitors see it everywhere.
const HIDDEN_ROUTES = ['/admin', '/bossjutt'];

const WhatsAppButton = () => {
  const pathname = usePathname();
  // The server doesn't know who is signed in, so draw the button only in the browser —
  // otherwise an admin could still get it from the server-rendered page.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  // Read the cached profile directly (no Supabase needed just to hide the button for admins).
  const user = readCachedUser();
  if (user?.is_admin) return null;
  if (HIDDEN_ROUTES.some((p) => pathname === p || pathname?.startsWith(`${p}/`))) return null;

  const phoneNumber = "923325191625";
  const message = "Hello! I need more information about AsianFX signals.";
  const whatsappUrl = `https://wa.me/${phoneNumber}?text=${encodeURIComponent(message)}`;

  return (
    <a
      href={whatsappUrl}
      className="whatsapp-float"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Chat with us on WhatsApp"
    >
      <FaWhatsapp size={28} />
    </a>
  );
};

export default WhatsAppButton;
