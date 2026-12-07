"use client";

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * Pedido de confirmação para ações que se fazem já e não se desfazem (usa o Dialog do projeto, nunca window.confirm).
 * O foco abre em «Cancelar»: Enter sem querer não executa a ação.
 */
export function ConfirmarDialog({
  aberto, titulo, descricao, detalhe, itens, itensMais = 0, textoConfirmar, aoConfirmar, aoCancelar, ocupado = false, destrutivo = false,
}: {
  aberto: boolean;
  titulo: string;
  descricao: string;
  /** Linha a mais por baixo da descrição (ex.: «De: Casa A, Casa B»). */
  detalhe?: string;
  /** Lista curta por baixo da descrição (ex.: as casas afetadas), uma por linha; `itensMais` = quantas ficaram de fora. */
  itens?: string[];
  itensMais?: number;
  textoConfirmar: string;
  aoConfirmar: () => void;
  aoCancelar: () => void;
  ocupado?: boolean;
  /** Ação que não se desfaz: o botão de confirmar usa o estilo destrutivo. */
  destrutivo?: boolean;
}) {
  return (
    <Dialog open={aberto} onOpenChange={(o) => { if (!o && !ocupado) aoCancelar(); }}>
      <DialogHeader>
        <DialogTitle>{titulo}</DialogTitle>
        <DialogDescription>{descricao}</DialogDescription>
        {detalhe && <p className="mt-1 break-words text-sm font-medium" data-detalhe>{detalhe}</p>}
        {itens && itens.length > 0 && (
          <div className="mt-2 text-sm" data-lista-casas>
            <p className="text-muted-foreground">De:</p>
            <ul className="mt-0.5 list-disc space-y-0.5 pl-5 font-medium">
              {itens.map((n) => <li key={n} className="break-words">{n}</li>)}
            </ul>
            {itensMais > 0 && <p className="mt-0.5 pl-5 text-muted-foreground" data-mais>+ {itensMais} mais</p>}
          </div>
        )}
        <DialogClose onClick={aoCancelar} />
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" className="min-h-11" data-autofocus disabled={ocupado} onClick={aoCancelar}>Cancelar</Button>
        <Button variant={destrutivo ? "destructive" : "default"} className="min-h-11" disabled={ocupado} onClick={aoConfirmar}>{ocupado && <Loader2 className="h-4 w-4 animate-spin" />} {textoConfirmar}</Button>
      </DialogFooter>
    </Dialog>
  );
}
