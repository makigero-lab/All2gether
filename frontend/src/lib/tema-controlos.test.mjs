import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ler = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("ThemeToggle: ícone = tema atual, aviso com Desfazer que repõe a preferência anterior", () => {
  const s = ler("components/theme-toggle.tsx");
  assert.match(s, /escuro \? <Moon[^:]*: <Sun/);
  assert.match(s, /const anterior = pref/);
  assert.match(s, /rotulo: "Desfazer", aoClicar: \(\) => definir\(anterior\)/);
  assert.match(s, /Tema: \$\{/);
});

test("PortalHeader usa o menu de 3 opções em todos os tamanhos (sem sol/lua separado)", () => {
  const s = ler("components/portal/portal-header.tsx");
  assert.match(s, /<MenuTema \/>/);
  assert.doesNotMatch(s, /ThemeToggle|SeletorTema/);
  const m = ler("components/tema/menu-tema.tsx");
  for (const k of ["Escape", "ArrowDown", "ArrowUp", "pointerdown", "min-h-11", "h-11 w-11", "menuitemradio"]) assert.ok(m.includes(k), k);
  for (const k of ["Sistema", "Claro", "Escuro"]) assert.ok(m.includes(`"${k}"`), k);
});

test("Detalhe da tarefa da equipa: sem notas do hóspede, aviso de sucesso e cancelada só de leitura", () => {
  const d = ler("components/staff/detalhe-tarefa-client.tsx");
  assert.match(d, /mostrarNotasHospede=\{false\}/);
  assert.match(d, /mostrarAviso\(\{ texto: fechadaPeloSistema \? "Limpeza confirmada\." : "Limpeza concluída\.", tipo: "sucesso" \}\)/);
  assert.equal((d.match(/disabled=\{cancelada\}/g) || []).length, 2); // Marcar todos (secção e lista simples)
  assert.equal((d.match(/disabled=\{jaConcluida \|\| cancelada\}/g) || []).length, 2); // caixas da checklist
  const c = ler("components/detalhes-reserva-card.tsx");
  assert.match(c, /mostrarNotasHospede \? detalhes\.notas_hospede : null/);
});
