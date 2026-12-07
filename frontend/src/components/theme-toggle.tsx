"use client";

import { Sun, Moon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useAvisos } from "@/components/ui/avisos";
import { useEscuro, usePreferenciaTema } from "@/components/tema/use-tema";

/**
 * Botão sol/lua: troca entre claro e escuro (fica a escolha explícita, no cookie "all2gether_theme",
 * partilhado com o seletor Sistema/Claro/Escuro). O ícone mostra o tema ATUAL (lua = escuro, sol = claro);
 * o aria-label diz para onde muda. Depois de tocar aparece «Tema: Claro/Escuro» com «Desfazer», que repõe a
 * preferência anterior (incluindo «Sistema»). O tamanho por omissão é o da barra do gestor (32 px);
 * `className` permite um alvo de 44 px nas áreas de telemóvel.
 */
export function ThemeToggle({ className = "h-8 w-8" }: { className?: string }) {
  const escuro = useEscuro();
  const { pref, definir } = usePreferenciaTema();
  const { mostrar } = useAvisos();
  const nome = escuro ? "Mudar para o modo claro" : "Mudar para o modo escuro";

  function alternar() {
    const anterior = pref;
    const novo = escuro ? "light" : "dark";
    definir(novo);
    mostrar({
      texto: `Tema: ${novo === "dark" ? "Escuro" : "Claro"}`,
      acao: { rotulo: "Desfazer", aoClicar: () => definir(anterior) },
    });
  }

  return (
    <Button variant="ghost" size="icon" className={`${className} text-muted-foreground`} onClick={alternar} aria-label={nome} title={nome}>
      {escuro ? <Moon className="h-4 w-4" aria-hidden /> : <Sun className="h-4 w-4" aria-hidden />}
    </Button>
  );
}
