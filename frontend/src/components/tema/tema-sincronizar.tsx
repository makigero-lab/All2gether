"use client";

import { useEffect } from "react";

import { aplicarTema, EVENTO_TEMA, lerPreferencia } from "@/lib/tema";

/**
 * Montado uma vez no layout raiz. Reaplica o tema quando o sistema muda (preferência "Sistema") e
 * quando outro separador altera o cookie, e garante a cor da barra do browser depois da hidratação.
 */
export function TemaSincronizar() {
  useEffect(() => {
    const reaplicar = () => aplicarTema(lerPreferencia(document.cookie));
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    reaplicar();
    mq.addEventListener("change", reaplicar);
    window.addEventListener("focus", reaplicar);
    window.addEventListener(EVENTO_TEMA, reaplicar);
    return () => {
      mq.removeEventListener("change", reaplicar);
      window.removeEventListener("focus", reaplicar);
      window.removeEventListener(EVENTO_TEMA, reaplicar);
    };
  }, []);
  return null;
}
