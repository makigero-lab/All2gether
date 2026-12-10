"use client";

import { useEffect, useState } from "react";
import { ehAdmin, lerUtilizador } from "@/lib/auth";

/** `null` enquanto se confirma a sessão; depois `true` (admin, incluindo sessão de suporte) ou `false` (gestor). */
export function useEhAdmin(): boolean | null {
  const [admin, setAdmin] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelado = false;
    lerUtilizador().then((u) => { if (!cancelado) setAdmin(ehAdmin(u)); });
    return () => { cancelado = true; };
  }, []);
  return admin;
}
