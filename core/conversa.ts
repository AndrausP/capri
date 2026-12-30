import type { Banco } from "./banco.ts";

export type Papel = "user" | "assistant";

export interface Mensagem {
  id: number;
  chave: string | null;
  resposta_a: string | null;
  papel: Papel;
  texto: string;
  quando: number;
  tela: string;
}

export interface Memoria {
  id: number;
  texto: string;
  origem: string;
  quando: number;
}

export interface Achado {
  tipo: "mensagem" | "memoria";
  id: number;
  papel: Papel | null;
  texto: string;
  quando: number;
}

const BLOCO = 30;

export class Conversa {
  readonly #banco: Banco;

  constructor(banco: Banco) {
    this.#banco = banco;
  }

  adicionar(
    papel: Papel, texto: string, quando: number, tela: string,
    ids: { chave?: string; respostaA?: string } = {},
  ): Mensagem {
    return this.#banco.transacao(() => {
      const { id } = this.#banco.rodar(
        "INSERT INTO mensagens (chave, resposta_a, papel, texto, quando, tela) VALUES (?, ?, ?, ?, ?, ?)",
        ids.chave ?? null, ids.respostaA ?? null, papel, texto, quando, tela,
      );
      this.#indexar(texto, "mensagem", id);
      return this.#banco.um<Mensagem>("SELECT * FROM mensagens WHERE id = ?", id)!;
    });
  }

  porChave(chave: string): Mensagem | undefined {
    return this.#banco.um("SELECT * FROM mensagens WHERE chave = ?", chave);
  }

  respostaDe(chave: string): Mensagem | undefined {
    return this.#banco.um("SELECT * FROM mensagens WHERE resposta_a = ?", chave);
  }

  /** Últimas mensagens em ordem, para a tela; `antesDe` pagina para trás. */
  recentes(limite: number, antesDe = Number.MAX_SAFE_INTEGER): Mensagem[] {
    return this.#banco.todos<Mensagem>(
      "SELECT * FROM mensagens WHERE id < ? ORDER BY id DESC LIMIT ?", antesDe, limite,
    ).reverse();
  }

  /**
   * Trecho que vai para o modelo, de 30 a 59 mensagens, com a pergunta no fim. Mensagens
   * posteriores ainda sem resposta ficam de fora: cada uma tem a sua vez. O começo só anda
   * de 30 em 30 para o prefixo ficar igual entre pedidos e o cache valer.
   */
  janela(pergunta: Mensagem): Mensagem[] {
    const antes = `FROM mensagens WHERE id <> ?1 AND (id < ?1 OR papel = 'assistant'
      OR chave IN (SELECT resposta_a FROM mensagens WHERE resposta_a IS NOT NULL))`;
    const { total } = this.#banco.um<{ total: number }>(`SELECT count(*) + 1 AS total ${antes}`, pergunta.id)!;
    const pular = Math.max(0, Math.floor((total - BLOCO) / BLOCO) * BLOCO);
    const linhas = this.#banco.todos<Mensagem>(`SELECT * ${antes} ORDER BY id LIMIT -1 OFFSET ?2`, pergunta.id, pular);
    linhas.push(pergunta);
    return linhas.slice(linhas.findIndex((m) => m.papel === "user"));
  }

  ultimaDele(): number | undefined {
    return this.#banco.um<{ quando: number }>(
      "SELECT quando FROM mensagens WHERE papel = 'user' ORDER BY id DESC LIMIT 1",
    )?.quando;
  }

  memorias(): Memoria[] {
    return this.#banco.todos("SELECT * FROM memorias ORDER BY id");
  }

  guardarMemoria(texto: string, origem: string, quando: number): number {
    return this.#banco.transacao(() => {
      const { id } = this.#banco.rodar(
        "INSERT INTO memorias (texto, origem, quando) VALUES (?, ?, ?)", texto, origem, quando,
      );
      this.#indexar(texto, "memoria", id);
      return id;
    });
  }

  esquecerMemoria(id: number): boolean {
    return this.#banco.transacao(() => {
      this.#banco.rodar("DELETE FROM indice WHERE tipo = 'memoria' AND origem = ?", id);
      return this.#banco.rodar("DELETE FROM memorias WHERE id = ?", id).mudou > 0;
    });
  }

  /** Procura qualquer das palavras, sem acento e pelo começo da palavra. */
  buscar(consulta: string, limite = 12): Achado[] {
    const palavras = consulta.match(/[\p{L}\p{N}]+/gu);
    if (!palavras) return [];
    return this.#banco.todos(
      `SELECT i.tipo, coalesce(m.id, r.id) AS id, m.papel,
              coalesce(m.texto, r.texto) AS texto, coalesce(m.quando, r.quando) AS quando
         FROM indice i
         LEFT JOIN mensagens m ON i.tipo = 'mensagem' AND m.id = i.origem
         LEFT JOIN memorias r ON i.tipo = 'memoria' AND r.id = i.origem
        WHERE indice MATCH ? ORDER BY rank LIMIT ?`,
      palavras.map((p) => `"${p}"*`).join(" OR "), limite,
    );
  }

  #indexar(texto: string, tipo: Achado["tipo"], id: number): void {
    this.#banco.rodar("INSERT INTO indice (texto, tipo, origem) VALUES (?, ?, ?)", texto, tipo, id);
  }
}
