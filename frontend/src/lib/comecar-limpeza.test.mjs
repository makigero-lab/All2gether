import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const compilar = (url) => ts.transpileModule(readFileSync(new URL(url, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const m = { exports: {} };
new Function("module", "exports", compilar("./comecar-limpeza.ts"))(m, m.exports);
const { podeComecarLimpeza } = m.exports;

const agora = new Date(2026, 11, 7, 12, 0, 0); // 07/12/2026 12:00 locais
const dia = (offset, h = 10) => new Date(2026, 11, 7 + offset, h, 0, 0).toISOString();

test("«Comecei»: limpeza de hoje aparece; de amanhã não", () => {
  assert.equal(podeComecarLimpeza({ estado: "atribuida", data: dia(0, 23) }, agora), true);
  assert.equal(podeComecarLimpeza({ estado: "atribuida", data: dia(1, 10) }, agora), false);
});

test("«Comecei»: dias passados por fechar aparecem; outros estados e sem data não", () => {
  assert.equal(podeComecarLimpeza({ estado: "atribuida", data: dia(-1) }, agora), true);
  assert.equal(podeComecarLimpeza({ estado: "em_curso", data: dia(0) }, agora), false);
  assert.equal(podeComecarLimpeza({ estado: "atribuida", data: null }, agora), false);
  assert.equal(podeComecarLimpeza({ estado: "atribuida" }, agora), false);
  assert.equal(podeComecarLimpeza({ estado: "atribuida", data: "lixo" }, agora), false);
});

// Regressão (ronda 2): a página do detalhe não passava `data` ao DetalheTarefaClient e o botão desaparecia para toda a gente.
test("a página do detalhe passa `data` ao DetalheTarefaClient e o cliente usa podeComecarLimpeza", () => {
  const pagina = readFileSync(new URL("../app/staff/tarefas/[id]/page.tsx", import.meta.url), "utf8");
  const bloco = pagina.slice(pagina.indexOf("const tarefaAdaptada"), pagina.indexOf("const checklist"));
  assert.match(bloco, /\bdata:\s*tarefa\.data\b/);
  const cliente = readFileSync(new URL("../components/staff/detalhe-tarefa-client.tsx", import.meta.url), "utf8");
  assert.match(cliente, /podeComecarLimpeza\(\{\s*estado:\s*estadoLocal,\s*data:\s*tarefa\.data\s*\}/);
});
