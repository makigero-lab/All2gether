"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SeletorTema } from "@/components/tema/seletor-tema";

/** «Aspeto»: Sistema (segue o telemóvel, claro de dia e escuro à noite), Claro ou Escuro. */
export function AspetoCard() {
  return (
    <Card className="w-full max-w-lg">
      <CardHeader>
        <CardTitle className="text-base">Aspeto</CardTitle>
        <p className="text-sm text-muted-foreground">«Sistema» segue o telemóvel, claro de dia e escuro à noite.</p>
      </CardHeader>
      <CardContent>
        <SeletorTema />
      </CardContent>
    </Card>
  );
}
