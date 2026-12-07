"use client";

import { Monitor, Moon, Sun } from "lucide-react";

import { cn } from "@/lib/utils";
import type { PreferenciaTema } from "@/lib/tema";
import { usePreferenciaTema } from "@/components/tema/use-tema";

const OPCOES: { valor: PreferenciaTema; rotulo: string; Icone: typeof Sun }[] = [
  { valor: "system", rotulo: "Sistema", Icone: Monitor },
  { valor: "light", rotulo: "Claro", Icone: Sun },
  { valor: "dark", rotulo: "Escuro", Icone: Moon },
];

/**
 * Controlo de 3 posições (Sistema / Claro / Escuro). `compacto` só mostra os ícones (barra do
 * proprietário); o nome continua no aria-label. Alvos de 44 px de altura.
 */
export function SeletorTema({ compacto = false, className }: { compacto?: boolean; className?: string }) {
  const { pref, definir } = usePreferenciaTema();
  return (
    <div role="radiogroup" aria-label="Aspeto da aplicação" className={cn("flex overflow-hidden rounded-lg border border-ctl", className)}>
      {OPCOES.map(({ valor, rotulo, Icone }) => {
        const ativo = pref === valor;
        return (
          <button
            key={valor}
            type="button"
            role="radio"
            aria-checked={ativo}
            aria-label={rotulo}
            title={rotulo}
            onClick={() => definir(valor)}
            className={cn(
              "inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 border-r border-ctl px-3 text-sm font-semibold transition-colors last:border-r-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              compacto && "min-w-11 px-0",
              ativo ? "bg-accent text-accent-foreground" : "bg-card text-foreground hover:bg-accent/60",
            )}
          >
            <Icone className="h-4 w-4 shrink-0" aria-hidden />
            {!compacto && <span>{rotulo}</span>}
          </button>
        );
      })}
    </div>
  );
}
