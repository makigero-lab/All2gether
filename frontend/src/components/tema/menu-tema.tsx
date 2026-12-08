"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";

import { cn } from "@/lib/utils";
import { useMenuDentroDoEcra } from "@/components/ui/use-menu-dentro-do-ecra";
import type { PreferenciaTema } from "@/lib/tema";
import { useEscuro, usePreferenciaTema } from "@/components/tema/use-tema";

const OPCOES: { valor: PreferenciaTema; rotulo: string; Icone: typeof Sun }[] = [
  { valor: "system", rotulo: "Sistema", Icone: Monitor },
  { valor: "light", rotulo: "Claro", Icone: Sun },
  { valor: "dark", rotulo: "Escuro", Icone: Moon },
];

/**
 * Botão do aspeto (proprietário e lavandaria), igual em telemóvel e computador: mostra o tema atual
 * (lua = escuro, sol = claro) e abre um menu com Sistema / Claro / Escuro, com visto na opção ativa.
 * Teclado: setas, Home/End, Enter/Espaço escolhem, Esc fecha e devolve o foco ao botão, Tab fecha.
 * Fecha também ao tocar fora. Alvos de 44 px.
 */
export function MenuTema({ className }: { className?: string }) {
  const escuro = useEscuro();
  const { pref, definir } = usePreferenciaTema();
  const [aberto, setAberto] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const itens = useRef<(HTMLButtonElement | null)[]>([]);
  const idMenu = useId();
  const painel = useMenuDentroDoEcra(aberto);

  // Ao abrir, o foco vai para a opção ativa.
  useEffect(() => {
    if (!aberto) return;
    const i = Math.max(0, OPCOES.findIndex((o) => o.valor === pref));
    itens.current[i]?.focus();
    // só ao abrir: mudar a preferência com o menu aberto fecha-o logo a seguir
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberto]);

  // Tocar/clicar fora fecha.
  useEffect(() => {
    if (!aberto) return;
    function fora(e: PointerEvent) {
      if (raiz.current && !raiz.current.contains(e.target as Node)) setAberto(false);
    }
    document.addEventListener("pointerdown", fora);
    return () => document.removeEventListener("pointerdown", fora);
  }, [aberto]);

  function fechar(devolverFoco: boolean) {
    setAberto(false);
    if (devolverFoco) botao.current?.focus();
  }

  function aoTeclado(e: React.KeyboardEvent) {
    const atual = itens.current.findIndex((el) => el === document.activeElement);
    const mover = (i: number) => {
      e.preventDefault();
      itens.current[(i + OPCOES.length) % OPCOES.length]?.focus();
    };
    if (e.key === "ArrowDown") mover(atual + 1);
    else if (e.key === "ArrowUp") mover(atual - 1);
    else if (e.key === "Home") mover(0);
    else if (e.key === "End") mover(OPCOES.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      fechar(true);
    } else if (e.key === "Tab") setAberto(false);
  }

  const atual = OPCOES.find((o) => o.valor === pref)!.rotulo;
  const rotuloBotao = `Aspeto: ${atual}`;

  return (
    <div className={cn("relative", className)} ref={raiz}>
      <button
        ref={botao}
        type="button"
        onClick={() => setAberto((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !aberto) {
            e.preventDefault();
            setAberto(true);
          }
        }}
        aria-label={rotuloBotao}
        title={rotuloBotao}
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={aberto ? idMenu : undefined}
        className="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {escuro ? <Moon className="h-4 w-4" aria-hidden /> : <Sun className="h-4 w-4" aria-hidden />}
      </button>

      {aberto && (
        <div
          id={idMenu}
          ref={painel}
          role="menu"
          aria-label="Aspeto da aplicação"
          onKeyDown={aoTeclado}
          className="absolute right-0 top-full z-50 mt-1 w-44 rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {OPCOES.map(({ valor, rotulo, Icone }, i) => {
            const ativo = pref === valor;
            return (
              <button
                key={valor}
                ref={(el) => {
                  itens.current[i] = el;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={ativo}
                tabIndex={-1}
                onClick={() => {
                  definir(valor);
                  fechar(true);
                }}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2 rounded-sm px-3 text-sm transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  ativo && "font-semibold",
                )}
              >
                <Icone className="h-4 w-4 shrink-0" aria-hidden />
                <span className="flex-1 text-left">{rotulo}</span>
                {ativo && <Check className="h-4 w-4 shrink-0" aria-hidden />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
