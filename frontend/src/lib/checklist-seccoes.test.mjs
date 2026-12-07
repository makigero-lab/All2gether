import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const src = readFileSync(new URL("./checklist-seccoes.ts", import.meta.url), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const mod = { exports: {} };
new Function("module", "exports", js)(mod, mod.exports);
const { seccoesVisiveis, urlItemChecklist, urlSeccaoChecklist } = mod.exports;

const it = (texto, concluido = false) => ({ texto, concluido });
const checklist = [
  { nome: "Vazia", items: [] },
  { nome: "Quartos", items: [it("a"), it("b", true)] },
  { nome: "Sem itens", items: undefined },
  { nome: "Cozinha", items: [it("c")] },
];

test("secções vazias saem do ecrã mas as visíveis guardam o índice original", () => {
  const v = seccoesVisiveis(checklist);
  assert.deepEqual(v.map((s) => [s.nome, s.origem]), [["Quartos", 1], ["Cozinha", 3]]);
});

test("os URLs usam o índice original, não a posição filtrada (bug: Cozinha gravava Quartos)", () => {
  const v = seccoesVisiveis(checklist);
  const cozinhaPosicao = v.findIndex((s) => s.nome === "Cozinha");
  assert.equal(cozinhaPosicao, 1);
  assert.equal(urlSeccaoChecklist("T1", v[cozinhaPosicao].origem), "/api/staff/tarefas/T1/checklist/3");
  assert.equal(urlItemChecklist("T1", v[0].origem, 1), "/api/staff/tarefas/T1/checklist/1/item/1");
});

test("tarefa concluída: tudo marcado; sem checklist: lista vazia", () => {
  assert.ok(seccoesVisiveis(checklist, true).every((s) => s.items.every((i) => i.concluido)));
  assert.deepEqual(seccoesVisiveis(undefined), []);
  assert.deepEqual(seccoesVisiveis(null), []);
});

test("não muda a checklist de origem", () => {
  const antes = JSON.stringify(checklist);
  seccoesVisiveis(checklist, true);
  assert.equal(JSON.stringify(checklist), antes);
});
