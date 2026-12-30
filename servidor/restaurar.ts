import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Banco } from "../core/banco.ts";
import { lerConfig } from "./config.ts";
import { destrancar } from "./copia.ts";
import { conversar, Desistencia, type Terminal } from "./pergunta.ts";

// Uso: npm run restaurar -- capri-2026-12-27.capri   (com o servidor parado)
async function restaurar({ perguntar }: Terminal): Promise<void> {
  const [arquivo] = process.argv.slice(2);
  if (!arquivo) throw new Desistencia("Diga qual cópia: npm run restaurar -- capri-AAAA-MM-DD.capri");
  if (!existsSync(arquivo)) throw new Desistencia(`Não achei o arquivo ${arquivo}.`);
  const senha = process.env.CAPRI_SENHA_DA_COPIA ?? await perguntar("Senha da cópia (não aparece na tela): ", true);

  const { banco: destino } = lerConfig();
  const novo = `${destino}.novo`;
  mkdirSync(dirname(destino), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(novo, destrancar(readFileSync(arquivo), senha), { mode: 0o600 });
    new Banco(novo).fechar(); // Abre antes de trocar: cópia estragada não derruba o que está no lugar.
  } catch (erro) {
    rmSync(novo, { force: true });
    throw new Desistencia(erro instanceof Error ? erro.message : String(erro));
  }
  if (existsSync(destino)) {
    const antigo = `${destino}.antes-de-restaurar`;
    // Abrir e fechar junta ao arquivo principal o que ainda estava no diário do SQLite.
    new Banco(destino).fechar();
    renameSync(destino, antigo);
    console.log(`O banco que estava no lugar virou ${antigo}.`);
  }
  renameSync(novo, destino);
  console.log(`Cópia restaurada em ${destino}.`);
}

await conversar(restaurar, process.stderr);
