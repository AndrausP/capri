import { mkdirSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Banco } from "../core/banco.ts";
import type { Capri } from "../core/capri.ts";
import type { Deposito } from "./deposito.ts";
import type { Google } from "./google.ts";
import type { Pluggy } from "./pluggy.ts";
import type { Push } from "./push.ts";

const INTERVALO = 20_000;
const INTERVALO_AGENDA = 2 * 60_000;
const COPIAS = 7;

/** O relógio da casa: cria e entrega avisos e faz a cópia do dia. Devolve como parar. */
export function ligarRotina(
  capri: Capri, push: Push, google: Google, pluggy: Pluggy, deposito: Deposito, pasta: string,
): () => void {
  let ocupada = false;
  const rodada = async () => {
    if (ocupada) return;
    ocupada = true;
    // Cada parte cai sozinha: um erro na cópia não pode calar os lembretes.
    for (const parte of [
      () => capri.avisos.verificar(capri.relogio()),
      () => {
        const queda = google.queda();
        for (const { chave, texto } of [...(queda ? [queda] : []), ...pluggy.quedas(), ...deposito.quedas()]) {
          capri.avisos.ligacaoCaiu(chave, texto, capri.relogio());
        }
      },
      () => push.entregar(),
      () => capri.anexos.limpar(capri.relogio()),
      () => copiar(capri.banco, pasta, capri.tempo.dia(capri.relogio())),
    ]) {
      try {
        await parte();
      } catch (erro) {
        console.error("Falha na rotina:", erro);
      }
    }
    ocupada = false;
  };
  // A rede corre por fora: Google ou Pluggy lentos não podem atrasar um lembrete.
  const buscar = () => {
    google.sincronizar().catch((erro: unknown) => console.error("A agenda do Google não veio:", erro));
    pluggy.sincronizar().catch((erro: unknown) => console.error("O extrato não veio:", erro));
    deposito.sincronizar().catch((erro: unknown) => console.error("A cópia não saiu do servidor:", erro));
  };
  void rodada();
  buscar();
  const relogios = [setInterval(() => void rodada(), INTERVALO), setInterval(buscar, INTERVALO_AGENDA)];
  return () => relogios.forEach((r) => clearInterval(r));
}

/** Uma cópia por dia do banco, guardando as últimas sete. */
export function copiar(banco: Banco, pasta: string, dia: string): void {
  const destino = join(pasta, `capri-${dia}.db`);
  if (existsSync(destino)) return;
  mkdirSync(pasta, { recursive: true, mode: 0o700 });
  banco.rodar("VACUUM INTO ?", destino);
  const copias = readdirSync(pasta).filter((f) => /^capri-\d{4}-\d\d-\d\d\.db$/.test(f)).sort();
  for (const velha of copias.slice(0, -COPIAS)) rmSync(join(pasta, velha));
}
