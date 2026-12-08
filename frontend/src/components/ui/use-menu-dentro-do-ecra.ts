"use client";

import { useLayoutEffect, useRef } from "react";

const MARGEM = 8;

/**
 * Mantém um menu flutuante (position: absolute) todo dentro da janela. O menu fica ancorado ao
 * botão como antes, mas se o ancorar à direita o fizer sair pelo lado esquerdo (botão perto da
 * esquerda num telemóvel), ou o inverso, desloca-o na horizontal o mínimo necessário. Também
 * limita a largura ao ecrã. Devolve a ref a pôr no elemento do menu; `aberto` re-mede ao abrir.
 */
export function useMenuDentroDoEcra<T extends HTMLElement = HTMLDivElement>(aberto: boolean) {
  const ref = useRef<T>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!aberto || !el) return;

    function ajustar() {
      if (!el) return;
      el.style.transform = "";
      const largura = document.documentElement.clientWidth;
      el.style.maxWidth = `${largura - 2 * MARGEM}px`;
      const r = el.getBoundingClientRect();
      let desloca = 0;
      if (r.right > largura - MARGEM) desloca = largura - MARGEM - r.right;
      if (r.left + desloca < MARGEM) desloca = MARGEM - r.left;
      el.style.transform = desloca ? `translateX(${Math.round(desloca)}px)` : "";
    }

    ajustar();
    window.addEventListener("resize", ajustar);
    return () => window.removeEventListener("resize", ajustar);
  }, [aberto]);

  return ref;
}
