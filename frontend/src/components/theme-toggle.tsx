"use client";

import { Sun, Moon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useEscuro, usePreferenciaTema } from "@/components/tema/use-tema";

/**
 * Botão sol/lua: troca entre claro e escuro (fica a escolha explícita, no cookie "all2gether_theme",
 * partilhado com o seletor Sistema/Claro/Escuro). O tamanho por omissão é o da barra do gestor (32 px);
 * `className` permite um alvo de 44 px nas áreas de telemóvel.
 */
export function ThemeToggle({ className = "h-8 w-8" }: { className?: string }) {
  const escuro = useEscuro();
  const { definir } = usePreferenciaTema();
  const nome = escuro ? "Mudar para o modo claro" : "Mudar para o modo escuro";

  return (
    <Button
      variant="ghost"
      size="icon"
      className={`${className} text-muted-foreground`}
      onClick={() => definir(escuro ? "light" : "dark")}
      aria-label={nome}
      title={nome}
    >
      {escuro ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
    </Button>
  );
}
