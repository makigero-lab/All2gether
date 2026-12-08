"use client";

import { AlertCircle, BedDouble, CheckCircle2, Droplet, Info, RectangleHorizontal, Shirt, Smile } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  ROTULO_ESTADO,
  fraseKit,
  listaDePecas,
  nomeCurto,
  textoPecas,
  type KitDTO,
  type KitLinhaDTO,
} from "@/lib/kit-roupa";

const ICONES: Record<string, React.ComponentType<{ className?: string }>> = {
  cama: BedDouble,
  banho: Droplet,
  rosto: Smile,
  tapete: RectangleHorizontal,
};

/** Cores por estado: só tokens já aprovados (âmbar = status-porat, verde = status-conc). */
const COR_FAIXA: Record<KitDTO["estado"], string> = {
  falta: "border-status-porat/40 bg-status-porat-bg text-status-porat",
  parcial: "border-status-porat/40 bg-status-porat-bg text-status-porat",
  entregue: "border-status-conc/40 bg-status-conc-bg text-status-conc",
};

function Chip({ linha, estado, grande }: { linha: KitLinhaDTO; estado: KitDTO["estado"]; grande?: boolean }) {
  const Icone = ICONES[linha.peca_id] ?? Shirt;
  const parcial = estado === "parcial";
  const completa = parcial && linha.entregue >= linha.previsto;
  const emFalta = parcial && !completa;
  const n = parcial ? linha.entregue : linha.previsto;
  const texto = nomeCurto(linha, linha.previsto);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border bg-card px-2 text-sm text-foreground",
        grande ? "min-h-9 py-1.5" : "min-h-8 py-1",
        estado === "entregue" || completa ? "border-status-conc/50 text-status-conc" : "border-border",
        emFalta && "border-2 border-status-porat text-status-porat"
      )}
    >
      <Icone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <b className="font-semibold">{parcial ? `${linha.entregue}/${linha.previsto}` : n}</b>
      <span>{texto}</span>
      {emFalta && <span className="sr-only"> (falta {linha.falta})</span>}
    </span>
  );
}

/**
 * Faixa do kit de roupa (opção A do @Designer): estado + total, uma etiqueta por peça e, na entrega parcial,
 * a falta a âmbar. `compacto` troca as etiquetas pela frase da opção C (cartões da equipa, se ficarem longos).
 * O estado nunca vai só por cor: ícone + texto.
 */
export function KitFaixa({ kit, grande, compacto, className }: { kit: KitDTO; grande?: boolean; compacto?: boolean; className?: string }) {
  const Estado = kit.estado === "entregue" ? CheckCircle2 : AlertCircle;
  const linhas = kit.linhas ?? [];
  const legado = kit.legado || linhas.length === 0;
  const cama = linhas.find((l) => l.peca_id === "cama" && l.composicao);
  return (
    <div className={cn("rounded-md border px-3 py-2", COR_FAIXA[kit.estado], className)} role="group" aria-label={`Roupa limpa: ${ROTULO_ESTADO[kit.estado]}`}>
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Estado className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{ROTULO_ESTADO[kit.estado]}</span>
        {!legado && (
          <span className="ml-auto text-xs font-medium">
            {kit.estado === "parcial" ? `${textoPecas(kit.total_entregue)} de ${kit.total_previsto}` : textoPecas(kit.total_previsto)}
          </span>
        )}
      </div>
      {!legado && compacto && <p className="mt-1 text-sm font-normal text-foreground">{fraseKit(kit)}</p>}
      {!legado && !compacto && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {linhas.map((l) => (
            <Chip key={l.peca_id} linha={l} estado={kit.estado} grande={grande} />
          ))}
        </div>
      )}
      {!legado && !compacto && kit.estado === "parcial" && (
        <p className="mt-2 text-sm text-foreground">
          <b className="font-semibold text-status-porat">Falta:</b> {listaDePecas(linhas, "falta")}
        </p>
      )}
      {grande && !legado && cama && (
        <p className="mt-2 text-xs text-muted-foreground">1 jogo de cama = {cama.composicao}.</p>
      )}
    </div>
  );
}

/** Etiquetas «estimado» e «ajustado» (informação, não interativas). */
export function KitEtiquetas({ kit }: { kit: KitDTO }) {
  if (!kit.estimado && !kit.ajustado) return null;
  return (
    <>
      {kit.estimado && (
        <span
          className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-1.5 py-0.5 text-xs text-muted-foreground"
          title="Tipologia ou hóspedes desconhecidos: o kit é uma estimativa"
        >
          <Info className="h-3 w-3" aria-hidden="true" />
          estimado
        </span>
      )}
      {kit.ajustado && (
        <span className="inline-flex items-center rounded-md bg-status-atrib-bg px-1.5 py-0.5 text-xs font-medium text-status-atrib">ajustado</span>
      )}
    </>
  );
}
