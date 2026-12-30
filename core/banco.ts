import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS mensagens (
  id INTEGER PRIMARY KEY,
  chave TEXT UNIQUE,
  resposta_a TEXT,
  papel TEXT NOT NULL CHECK (papel IN ('user', 'assistant')),
  texto TEXT NOT NULL,
  quando INTEGER NOT NULL,
  tela TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS memorias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  texto TEXT NOT NULL,
  origem TEXT NOT NULL,
  quando INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS tarefas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  prazo TEXT,
  situacao TEXT NOT NULL DEFAULT 'aberta' CHECK (situacao IN ('aberta', 'feita', 'apagada')),
  adiamentos INTEGER NOT NULL DEFAULT 0,
  criada_em INTEGER NOT NULL,
  mexida_em INTEGER NOT NULL,
  feita_em INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS eventos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  detalhe TEXT NOT NULL DEFAULT '',
  inicio INTEGER NOT NULL,
  fim INTEGER NOT NULL,
  avisar_min INTEGER NOT NULL,
  desmarcado INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS eventos_inicio ON eventos (inicio);
CREATE TABLE IF NOT EXISTS acoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL CHECK (tipo IN ('marcar', 'desmarcar')),
  dados TEXT NOT NULL,
  situacao TEXT NOT NULL DEFAULT 'proposta' CHECK (situacao IN ('proposta', 'confirmada', 'recusada')),
  mensagem_id INTEGER REFERENCES mensagens (id),
  criada_em INTEGER NOT NULL,
  resolvida_em INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS lembretes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  texto TEXT NOT NULL,
  quando INTEGER NOT NULL,
  repetir TEXT NOT NULL DEFAULT 'nunca' CHECK (repetir IN ('nunca', 'dia', 'semana', 'mes')),
  dia_base INTEGER NOT NULL,
  furar_silencio INTEGER NOT NULL DEFAULT 0,
  situacao TEXT NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente', 'entregue', 'cancelado'))
) STRICT;
CREATE TABLE IF NOT EXISTS avisos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  regra TEXT NOT NULL,
  chave TEXT NOT NULL UNIQUE,
  texto TEXT NOT NULL,
  quando INTEGER NOT NULL,
  situacao TEXT NOT NULL DEFAULT 'pendente'
    CHECK (situacao IN ('pendente', 'enviado', 'sem_aparelho', 'falhou')),
  aberto_em INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS transacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  origem TEXT NOT NULL,
  descricao TEXT NOT NULL,
  categoria TEXT NOT NULL,
  centavos INTEGER NOT NULL CHECK (centavos > 0),
  quando INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS limites (
  categoria TEXT PRIMARY KEY,
  centavos INTEGER NOT NULL CHECK (centavos > 0)
) STRICT;
CREATE TABLE IF NOT EXISTS contas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  centavos INTEGER NOT NULL CHECK (centavos > 0),
  dia INTEGER NOT NULL CHECK (dia BETWEEN 1 AND 31),
  paga_ate TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS uso (
  id INTEGER PRIMARY KEY,
  quando INTEGER NOT NULL,
  modelo TEXT NOT NULL,
  entrada INTEGER NOT NULL,
  saida INTEGER NOT NULL,
  cache_escrita INTEGER NOT NULL,
  cache_leitura INTEGER NOT NULL,
  dolares REAL NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS estado (chave TEXT PRIMARY KEY, valor TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  chave_publica BLOB NOT NULL,
  contador INTEGER NOT NULL,
  transportes TEXT NOT NULL,
  aparelho TEXT NOT NULL,
  criada_em INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS convites (hash TEXT PRIMARY KEY, expira_em INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS sessoes (hash TEXT PRIMARY KEY, expira_em INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS inscricoes (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  criada_em INTEGER NOT NULL
) STRICT;
CREATE VIRTUAL TABLE IF NOT EXISTS indice
  USING fts5(texto, tipo UNINDEXED, origem UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
`;

/** Mudanças depois da primeira versão, em ordem. Só se acrescenta no fim: a posição é a versão do banco. */
const MIGRACOES = [
  // Cópia da agenda do Google. `pendente` é o que ainda falta levar para lá.
  `ALTER TABLE eventos ADD COLUMN google_id TEXT;
   ALTER TABLE eventos ADD COLUMN pendente TEXT CHECK (pendente IN ('criar', 'apagar'));
   ALTER TABLE eventos ADD COLUMN de_fora INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE eventos ADD COLUMN dia_todo INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE eventos ADD COLUMN convidados INTEGER NOT NULL DEFAULT 0;
   UPDATE eventos SET google_id = lower(hex(randomblob(16))), pendente = 'criar' WHERE desmarcado = 0;
   CREATE UNIQUE INDEX eventos_google ON eventos (google_id);`,
  // Extrato do banco. `externo` é o número da transação lá.
  `ALTER TABLE transacoes ADD COLUMN externo TEXT;
   CREATE UNIQUE INDEX transacoes_externo ON transacoes (externo);
   CREATE TABLE contas_banco (
     id TEXT PRIMARY KEY,
     nome TEXT NOT NULL,
     tipo TEXT NOT NULL CHECK (tipo IN ('corrente', 'poupanca', 'cartao')),
     centavos INTEGER NOT NULL,
     vence TEXT,
     atualizada_em INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE categorias (chave TEXT PRIMARY KEY, categoria TEXT NOT NULL) STRICT;`,
  // Foto e arquivo da conversa. `mensagem` fica vazia até ela ser mandada; `dados`, depois que vence.
  `CREATE TABLE anexos (
     id INTEGER PRIMARY KEY,
     chave TEXT NOT NULL UNIQUE,
     mensagem INTEGER REFERENCES mensagens (id),
     tipo TEXT NOT NULL CHECK (tipo IN ('foto', 'pdf', 'texto')),
     nome TEXT NOT NULL,
     dados BLOB,
     quando INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX anexos_mensagem ON anexos (mensagem);`,
  // Metas de dinheiro. O que foi guardado sobrevive à meta: apagar a anotação não devolve dinheiro à conta.
  `CREATE TABLE metas (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     nome TEXT NOT NULL,
     alvo INTEGER NOT NULL CHECK (alvo > 0),
     inicial INTEGER NOT NULL,
     ate TEXT
   ) STRICT;
   CREATE TABLE guardados (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     meta INTEGER REFERENCES metas (id) ON DELETE SET NULL,
     centavos INTEGER NOT NULL,
     quando INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX guardados_meta ON guardados (meta);`,
];

/** Acesso fino ao SQLite: consulta tipada, transação e o estado chave/valor. */
export class Banco {
  readonly bruto: DatabaseSync;

  constructor(caminho: string) {
    if (caminho !== ":memory:") mkdirSync(dirname(caminho), { recursive: true, mode: 0o700 });
    this.bruto = new DatabaseSync(caminho, { timeout: 5000 });
    this.bruto.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.bruto.exec(ESQUEMA);
    this.#migrar();
  }

  #migrar(): void {
    const versao = this.um<{ user_version: number }>("PRAGMA user_version")!.user_version;
    for (const [i, sql] of MIGRACOES.entries()) {
      if (i >= versao) this.transacao(() => this.bruto.exec(`${sql} PRAGMA user_version = ${i + 1};`));
    }
  }

  todos<T>(sql: string, ...valores: SQLInputValue[]): T[] {
    return this.bruto.prepare(sql).all(...valores) as T[];
  }

  um<T>(sql: string, ...valores: SQLInputValue[]): T | undefined {
    return this.bruto.prepare(sql).get(...valores) as T | undefined;
  }

  /** Executa e devolve quantas linhas mudaram e o último id. */
  rodar(sql: string, ...valores: SQLInputValue[]): { mudou: number; id: number } {
    const r = this.bruto.prepare(sql).run(...valores);
    return { mudou: Number(r.changes), id: Number(r.lastInsertRowid) };
  }

  /** Tudo ou nada. O trabalho precisa ser síncrono. */
  transacao<T>(trabalho: () => T): T {
    if (this.bruto.isTransaction) return trabalho();
    this.bruto.exec("BEGIN IMMEDIATE");
    try {
      const resultado = trabalho();
      this.bruto.exec("COMMIT");
      return resultado;
    } catch (erro) {
      this.bruto.exec("ROLLBACK");
      throw erro;
    }
  }

  ler(chave: string): string | undefined {
    return this.um<{ valor: string }>("SELECT valor FROM estado WHERE chave = ?", chave)?.valor;
  }

  gravar(chave: string, valor: string): void {
    this.rodar(
      "INSERT INTO estado VALUES (?, ?) ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor",
      chave, valor,
    );
  }

  /** O banco inteiro em um arquivo, como está agora. */
  copia(): Uint8Array {
    const pasta = mkdtempSync(join(tmpdir(), "capri-"));
    try {
      const arquivo = join(pasta, "copia.db");
      this.rodar("VACUUM INTO ?", arquivo);
      return readFileSync(arquivo);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  }

  apagar(...chaves: string[]): void {
    for (const chave of chaves) this.rodar("DELETE FROM estado WHERE chave = ?", chave);
  }

  fechar(): void {
    this.bruto.close();
  }
}
