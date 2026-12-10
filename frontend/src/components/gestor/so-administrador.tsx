import Link from "next/link";
import { ShieldAlert } from "lucide-react";

/** Aviso para quem abre por URL uma página reservada ao administrador (em vez de ecrãs vazios ou erros). */
export function SoAdministrador({ titulo }: { titulo: string }) {
  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6 lg:p-8">
      <h1 className="text-2xl font-bold tracking-tight">{titulo}</h1>
      <div role="status" className="flex items-start gap-3 rounded-lg border border-border bg-card p-4 text-sm">
        <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="space-y-2">
          <p className="font-medium">Esta página é só para o administrador.</p>
          <p className="text-muted-foreground">Se precisas de mudar alguma coisa aqui, fala com o administrador. O teu trabalho diário (limpezas, equipa, propriedades, reservas) não é afetado.</p>
          <Link href="/gestor" className="inline-flex min-h-11 items-center text-brand-text underline">Voltar ao painel</Link>
        </div>
      </div>
    </div>
  );
}
