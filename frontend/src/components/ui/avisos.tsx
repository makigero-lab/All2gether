"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { CheckCircle2 } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Avisos curtos (toast) que desaparecem sozinhos. Montado uma vez no layout raiz, por isso um aviso
 * criado antes de mudar de ecrã (ex.: «Limpeza concluída» ao voltar à lista) continua visível.
 * Um aviso novo substitui o anterior. `role="status"` (leitores de ecrã anunciam sem interromper).
 */
export interface AvisoOpcoes {
  texto: string;
  tipo?: "neutro" | "sucesso";
  /** Botão opcional (ex.: «Desfazer»). Fecha o aviso ao ser usado. */
  acao?: { rotulo: string; aoClicar: () => void };
  /** Duração em ms (por omissão 6000). */
  duracaoMs?: number;
}

interface AvisoAtivo extends AvisoOpcoes {
  id: number;
}

const AvisosContexto = createContext<{ mostrar: (o: AvisoOpcoes) => void } | null>(null);

const DURACAO_PADRAO_MS = 6000;
// WCAG 2.2.1: quem tem de agir (Desfazer) precisa de tempo; e o aviso pausa com o rato ou o foco por cima.
const DURACAO_COM_ACAO_MS = 10000;
const RETOMA_MIN_MS = 3000;

/**
 * Barras fixas em baixo (navegação da equipa, banner de notificações, barra de ações do detalhe) marcam-se com
 * `data-aviso-evitar`. O aviso mede-as ao aparecer e fica logo acima da mais alta (o resto da folga, incluindo a
 * área segura do telemóvel, já faz parte da altura dessas barras). Sem barras, fica em baixo.
 */
const MARCA_BARRA = "[data-aviso-evitar]";
const FOLGA_PX = 8;

function alturaOcupadaEmBaixo(): number {
  let max = 0;
  document.querySelectorAll<HTMLElement>(MARCA_BARRA).forEach((el) => {
    const r = el.getBoundingClientRect();
    // Só conta se estiver visível e na metade de baixo do ecrã (as barras fixas encostam ao fundo ou ficam um pouco acima dele).
    if (r.width === 0 || r.height === 0 || r.bottom <= window.innerHeight / 2 || r.top >= window.innerHeight) return;
    max = Math.max(max, window.innerHeight - r.top);
  });
  return max;
}

export function AvisosProvider({ children }: { children: React.ReactNode }) {
  const [aviso, setAviso] = useState<AvisoAtivo | null>(null);
  const pathname = usePathname();
  const [base, setBase] = useState(0);
  const contador = useRef(0);
  const temporizador = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fim = useRef(0);
  const duracaoAtual = useRef(DURACAO_PADRAO_MS);

  const fechar = useCallback(() => {
    if (temporizador.current) clearTimeout(temporizador.current);
    temporizador.current = null;
    setAviso(null);
  }, []);

  const mostrar = useCallback(
    (o: AvisoOpcoes) => {
      if (temporizador.current) clearTimeout(temporizador.current);
      contador.current += 1;
      setAviso({ ...o, id: contador.current });
      duracaoAtual.current = o.duracaoMs ?? (o.acao ? DURACAO_COM_ACAO_MS : DURACAO_PADRAO_MS);
      fim.current = Date.now() + duracaoAtual.current;
      temporizador.current = setTimeout(fechar, duracaoAtual.current);
    },
    [fechar],
  );

  const pausar = useCallback(() => {
    if (temporizador.current) clearTimeout(temporizador.current);
    temporizador.current = null;
  }, []);

  const retomar = useCallback(() => {
    if (temporizador.current) return;
    temporizador.current = setTimeout(fechar, Math.max(RETOMA_MIN_MS, fim.current - Date.now()));
  }, [fechar]);

  // Mede as barras fixas quando o aviso aparece (e se mudar de ecrã ou a janela mudar de tamanho enquanto está visível).
  useLayoutEffect(() => {
    if (!aviso) return;
    const medir = () => setBase(alturaOcupadaEmBaixo());
    medir();
    // Depois de mudar de ecrã as barras do ecrã novo montam um instante depois: volta a medir.
    const depois = setTimeout(medir, 200);
    window.addEventListener("resize", medir);
    return () => {
      clearTimeout(depois);
      window.removeEventListener("resize", medir);
    };
  }, [aviso, pathname]);

  useEffect(() => () => { if (temporizador.current) clearTimeout(temporizador.current); }, []);

  const valor = useMemo(() => ({ mostrar }), [mostrar]);
  const sucesso = aviso?.tipo === "sucesso";

  return (
    <AvisosContexto.Provider value={valor}>
      {children}
      {/* A região fica sempre no DOM para os leitores de ecrã anunciarem o texto novo. */}
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-[100] flex justify-center px-4"
        style={{ paddingBottom: base > 0 ? base + FOLGA_PX : "max(1rem, env(safe-area-inset-bottom))" }}
      >
        {aviso && (
          <div
            key={aviso.id}
            onPointerEnter={pausar}
            onPointerLeave={retomar}
            onFocus={pausar}
            onBlur={retomar}
            className={cn(
              "pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-lg px-4 py-2 text-sm font-medium shadow-lg",
              sucesso ? "bg-emerald-800 text-white" : "bg-foreground text-background",
            )}
          >
            {sucesso && <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden />}
            <span className="min-w-0 flex-1 break-words py-1">{aviso.texto}</span>
            {aviso.acao && (
              <button
                type="button"
                onClick={() => {
                  aviso.acao?.aoClicar();
                  fechar();
                }}
                className={cn(
                  "inline-flex min-h-11 shrink-0 items-center rounded-md px-3 font-semibold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2",
                  sucesso ? "focus-visible:ring-white" : "focus-visible:ring-background",
                )}
              >
                {aviso.acao.rotulo}
              </button>
            )}
          </div>
        )}
      </div>
    </AvisosContexto.Provider>
  );
}

/** Mostra avisos. Fora do provider (testes, páginas isoladas) não faz nada em vez de rebentar. */
export function useAvisos() {
  const ctx = useContext(AvisosContexto);
  return ctx ?? { mostrar: () => {} };
}
