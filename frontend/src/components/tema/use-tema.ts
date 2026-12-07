"use client";

import { useCallback, useSyncExternalStore } from "react";

import { EVENTO_TEMA, guardarPreferencia, lerPreferencia, resolverEscuro, type PreferenciaTema } from "@/lib/tema";

function subscrever(aviso: () => void) {
  window.addEventListener(EVENTO_TEMA, aviso);
  window.addEventListener("storage", aviso);
  return () => {
    window.removeEventListener(EVENTO_TEMA, aviso);
    window.removeEventListener("storage", aviso);
  };
}

const lerAtual = () => lerPreferencia(document.cookie);
const lerServidor = (): PreferenciaTema => "system";

/** Preferência de tema (Sistema/Claro/Escuro), partilhada por todos os controlos montados. */
export function usePreferenciaTema() {
  const pref = useSyncExternalStore(subscrever, lerAtual, lerServidor);
  const definir = useCallback((p: PreferenciaTema) => guardarPreferencia(p), []);
  return { pref, definir };
}

/** O tema efetivo é escuro? (para o ícone do botão sol/lua). Segue a preferência e o sistema. */
export function useEscuro() {
  const subscreverEscuro = useCallback((aviso: () => void) => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const parar = subscrever(aviso);
    mq.addEventListener("change", aviso);
    return () => {
      parar();
      mq.removeEventListener("change", aviso);
    };
  }, []);
  return useSyncExternalStore(subscreverEscuro, () => resolverEscuro(lerAtual(), window.matchMedia("(prefers-color-scheme: dark)").matches), () => false);
}
