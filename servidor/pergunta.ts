import { createInterface } from "node:readline";
import { Writable } from "node:stream";

/** Encerra o comando com uma explicação, sem o rastro de um defeito. */
export class Desistencia extends Error {}

export interface Terminal {
  /** Mostra o texto e espera uma linha. Escondida, ela não aparece enquanto é digitada e chega como foi digitada. */
  perguntar(texto: string, escondido?: boolean): Promise<string>;
}

/** Roda um comando que conversa pelo terminal. Tudo que ele mostra ao perguntar vai para `saida`. */
export async function conversar(comando: (terminal: Terminal) => Promise<void>, saida: NodeJS.WritableStream = process.stdout): Promise<void> {
  let mudo = false;
  const eco = new Writable({
    write(pedaco, _codificacao, pronto) {
      if (!mudo) saida.write(pedaco);
      pronto();
    },
  });
  const entrada = createInterface({ input: process.stdin, output: eco, terminal: process.stdin.isTTY, prompt: "" });
  const linhas = entrada[Symbol.asyncIterator]();
  try {
    await comando({
      async perguntar(texto, escondido = false) {
        saida.write(texto);
        mudo = escondido;
        const { value, done } = await linhas.next();
        mudo = false;
        if (escondido || !process.stdin.isTTY) saida.write("\n");
        if (done) throw new Desistencia("Nada foi gravado.");
        return escondido ? value : value.trim();
      },
    });
  } catch (erro) {
    if (!(erro instanceof Desistencia)) throw erro;
    // Sem process.exit: no Windows, sair com a conexão ainda fechando derruba o Node.
    console.error(erro.message);
    process.exitCode = 1;
  } finally {
    entrada.close();
  }
}
