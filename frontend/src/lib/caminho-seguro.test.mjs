/** Segurança (2026-12-21): redirecionamento aberto + XSS no ?from= do login e nos URLs das notificações. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const fonte = readFileSync(new URL("./caminho-seguro.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(fonte, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
const C = {};
new Function("require", "exports", outputText)(require, C);

test("caminhoInterno recusa tudo o que sai do site ou corre código", () => {
  const maus = [
    "https://x", "http://evil.example/gestor", "//x", "//evil.example", "/\\x", "/\\evil.example", "\\\\evil.example",
    "/%5Cx", "/%5cevil.example", "/%255Cx", "/%2F%2Fevil.example", "/%2f/evil.example", "/%252F%252Fevil.example",
    "javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "\tjavascript:alert(1)", "data:text/html,<script>alert(1)</script>",
    "/gestor%0a", "/gestor\n", "/gestor%00", "/gestor\u0085", "/%E0%A4%A", "gestor", "", " /gestor", "/".repeat(1) + "x".repeat(2100),
  ];
  for (const v of maus) assert.equal(C.caminhoInterno(v), null, `devia recusar ${JSON.stringify(v)}`);
  for (const v of [undefined, null, 42, {}, ["/gestor"]]) assert.equal(C.caminhoInterno(v), null);
});

test("caminhoInterno aceita caminhos internos e normaliza", () => {
  assert.equal(C.caminhoInterno("/gestor/tarefas?x=1"), "/gestor/tarefas?x=1");
  assert.equal(C.caminhoInterno("/gestor"), "/gestor");
  assert.equal(C.caminhoInterno("/staff/tarefas/abc#fim"), "/staff/tarefas/abc#fim");
  assert.equal(C.caminhoInterno("/gestor/../staff"), "/staff");
  assert.equal(C.caminhoInterno("/gestor/%2e%2e/staff"), "/staff");
  assert.equal(C.caminhoInterno("/"), "/");
});

test("destinoAposLogin: só a área do próprio perfil; o resto vai para a área própria", () => {
  assert.equal(C.destinoAposLogin("/gestor/tarefas?x=1", "/gestor"), "/gestor/tarefas?x=1");
  assert.equal(C.destinoAposLogin("/gestor", "/gestor"), "/gestor");
  assert.equal(C.destinoAposLogin("/staff/tarefas", "/gestor"), "/gestor");
  assert.equal(C.destinoAposLogin("/gestorx", "/gestor"), "/gestor");
  assert.equal(C.destinoAposLogin("/gestor/../staff", "/gestor"), "/gestor");
  assert.equal(C.destinoAposLogin("/gestor/tarefas", "/parceiro"), "/parceiro");
  assert.equal(C.destinoAposLogin("/parceiro/reservas", "/parceiro"), "/parceiro/reservas");
  assert.equal(C.destinoAposLogin("https://x", "/staff"), "/staff");
  assert.equal(C.destinoAposLogin("//evil.example", "/staff"), "/staff");
  assert.equal(C.destinoAposLogin("/\\evil.example", "/staff"), "/staff");
  assert.equal(C.destinoAposLogin("/%5Cevil.example", "/staff"), "/staff");
  assert.equal(C.destinoAposLogin("javascript:alert(document.domain)", "/gestor"), "/gestor");
  assert.equal(C.destinoAposLogin(" javascript:alert(1)", "/gestor"), "/gestor");
  assert.equal(C.destinoAposLogin(null, "/fornecedor"), "/fornecedor");
});
