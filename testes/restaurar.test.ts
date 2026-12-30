import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Banco } from "../core/banco.ts";
import { lerConfig } from "../servidor/config.ts";
import { trancar } from "../servidor/copia.ts";

const SENHA = " senha com espaço nas pontas ";

test("restaurar troca o banco, guarda o antigo e não mostra a senha; senha errada não mexe em nada", (t) => {
  const pasta = mkdtempSync(join(tmpdir(), "capri-restaurar-"));
  t.after(() => rmSync(pasta, { recursive: true, force: true }));
  const copia = join(pasta, "capri-2026-12-27.capri");
  const origem = new Banco(":memory:");
  origem.gravar("marca", "da cópia");
  writeFileSync(copia, trancar(origem.copia(), SENHA));

  const env: NodeJS.ProcessEnv = { ...process.env, CAPRI_PASTA: join(pasta, "casa") };
  delete env.CAPRI_SENHA_DA_COPIA;
  const rodar = (arquivo: string, senha: string) => {
    const r = spawnSync(process.execPath, ["servidor/restaurar.ts", arquivo], { env, input: `${senha}\n`, encoding: "utf8" });
    return { codigo: r.status, tudo: r.stdout + r.stderr };
  };
  const banco = join(pasta, "casa", lerConfig().banco.split(/[\\/]/).at(-1)!);
  const atual = new Banco(banco);
  atual.gravar("marca", "do servidor");
  atual.fechar();
  const marca = (arquivo: string) => {
    const b = new Banco(arquivo);
    const valor = b.ler("marca");
    b.fechar();
    return valor;
  };

  assert.match(rodar(join(pasta, "nada.capri"), SENHA).tudo, /Não achei o arquivo/);
  const errada = rodar(copia, SENHA.trim());
  assert.equal(errada.codigo, 1);
  assert.match(errada.tudo, /Senha errada/);
  assert.equal(marca(banco), "do servidor");
  assert.ok(!readdirSync(join(pasta, "casa")).some((f) => f.endsWith(".novo")));

  const certa = rodar(copia, SENHA);
  assert.equal(certa.codigo, 0, certa.tudo);
  assert.ok(!certa.tudo.includes(SENHA.trim()));
  assert.equal(marca(banco), "da cópia");
  assert.ok(existsSync(`${banco}.antes-de-restaurar`));
  assert.equal(marca(`${banco}.antes-de-restaurar`), "do servidor");
});
