import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const CHAVE = "chave-de-mentira-para-o-teste";

test("a chave só é guardada depois que a API aceita, sem aparecer na tela nem perder o resto", async (t) => {
  const pedidos: string[] = [];
  const api = createServer((req, res) => {
    pedidos.push(`${req.method} ${req.url}`);
    const aceita = req.headers.authorization === `Bearer ${CHAVE}`;
    res.writeHead(aceita ? 200 : 401, { "content-type": "application/json" });
    res.end(JSON.stringify(aceita
      ? { type: "model", id: "claude-sonnet-5-6", display_name: "x", created_at: "2026-01-01T00:00:00Z" }
      : { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
  }).listen(0, "127.0.0.1");
  await new Promise((r) => api.once("listening", r));
  const pasta = mkdtempSync(join(tmpdir(), "capri-chave-"));
  t.after(() => { api.close(); rmSync(pasta, { recursive: true, force: true }); });
  const arquivo = join(pasta, "capri.env");

  const rodar = (entrada: string) => new Promise<{ codigo: number | null; saida: string }>((pronto) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CAPRI_PASTA: pasta, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}` };
    for (const nome of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CAPRI_MODELO", "CAPRI_TETO_USD"]) delete env[nome];
    const p = spawn(process.execPath, ["servidor/chave.ts"], { env });
    let saida = "";
    p.stdout.on("data", (d) => { saida += d; });
    p.stderr.on("data", (d) => { saida += d; });
    p.on("close", (codigo) => pronto({ codigo, saida }));
    p.stdin.end(entrada);
  });

  const recusada = await rodar("outra-chave-que-nao-presta\n\n\n");
  assert.equal(recusada.codigo, 1);
  assert.match(recusada.saida, /recusou essa chave/);
  assert.ok(!existsSync(arquivo));

  writeFileSync(arquivo, "CAPRI_FUSO=America/Manaus\nANTHROPIC_API_KEY=velha\n");
  const sonnet = 1 + (await import("../core/precos.ts")).MODELOS.indexOf("claude-sonnet-5-6");
  const aceita = await rodar(`${CHAVE}\n${sonnet}\n12,50\n`);
  assert.equal(aceita.codigo, 0, aceita.saida);
  assert.ok(!aceita.saida.includes(CHAVE));
  assert.equal(readFileSync(arquivo, "utf8"),
    `CAPRI_FUSO=America/Manaus\nANTHROPIC_API_KEY=${CHAVE}\nCAPRI_MODELO=claude-sonnet-5-6\nCAPRI_TETO_USD=12.5\n`);
  assert.equal(pedidos.at(-1), "GET /v1/models/claude-sonnet-5-6");

  for (const ruim of ["\n", "", `${CHAVE}\n9\n\n`, `${CHAVE}\n\nmuito\n`]) assert.equal((await rodar(ruim)).codigo, 1);
  assert.match(readFileSync(arquivo, "utf8"), /CAPRI_TETO_USD=12\.5/);
});
