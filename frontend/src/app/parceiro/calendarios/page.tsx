"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, CalendarDays, Loader2 } from "lucide-react";
import { adminGet } from "@/lib/api";
import { CalendariosCasas, type CasaParaCalendario } from "@/components/parceiro/calendarios-casa";

/**
 * Calendários do proprietário (Airbnb, Booking.com): é ele que liga, testa, substitui e remove os das SUAS casas, com o
 * mesmo assistente por passos que o gestor usa. As decisões «é uma reserva / é um bloqueio» continuam na página de reservas.
 */
export default function ParceiroCalendariosPage() {
  const [casas, setCasas] = useState<CasaParaCalendario[] | null>(null);
  const [pendentes, setPendentes] = useState(0);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    // Os períodos por confirmar contam-se pela lista de reservas externas, por isso aparecem mesmo com a ligação em erro ou em pausa.
    adminGet<{ reservas_externas: unknown[] }>("/api/parceiro/reservas-externas?estado=por_confirmar")
      .then((r) => setPendentes((r.reservas_externas ?? []).length))
      .catch(() => { /* só informativo */ });
    adminGet<{ propriedades: CasaParaCalendario[] }>("/api/parceiro/propriedades")
      .then((c) => setCasas(c.propriedades ?? []))
      .catch(() => setErro("Não foi possível carregar as tuas casas."));
  }, []);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6 lg:p-8">
      <div className="space-y-1">
        <Link href="/parceiro/reservas" className="inline-flex min-h-11 items-center gap-1 text-sm text-brand-text hover:underline sm:min-h-9"><ArrowLeft className="h-4 w-4" /> Voltar às reservas</Link>
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><CalendarDays className="h-6 w-6 text-brand-text" /> Calendários (Airbnb, Booking.com)</h1>
        <p className="text-sm text-muted-foreground">Liga o calendário de cada casa para as reservas do Airbnb e da Booking.com chegarem sozinhas à All2gether e as limpezas ficarem marcadas. Também podes testar, substituir o link ou remover.</p>
        {pendentes > 0 && (
          <p className="text-sm">{pendentes} {pendentes === 1 ? "período por confirmar" : "períodos por confirmar"}. <Link href="/parceiro/reservas" className="inline-flex min-h-11 items-center text-brand-text underline sm:min-h-0">Responder na página de reservas</Link></p>
        )}
        <p className="text-sm"><Link href="/parceiro/acordo" className="inline-flex min-h-11 items-center text-brand-text underline sm:min-h-9">Acordo de tratamento de dados</Link></p>
      </div>
      {erro && <p role="alert" className="flex items-center gap-2 text-sm text-destructive"><AlertCircle className="h-4 w-4" /> {erro}</p>}
      {!casas && !erro && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> A carregar…</p>}
      {casas && <CalendariosCasas apiBase="/api/parceiro" casas={casas} comAssistente />}
    </main>
  );
}
