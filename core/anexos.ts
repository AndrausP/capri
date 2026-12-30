import type { BetaImageBlockParam, BetaRequestDocumentBlock } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Banco } from "./banco.ts";
import { DIA } from "./tempo.ts";

export type TipoDeAnexo = "foto" | "pdf" | "texto";

export interface AnexoNaTela {
  chave: string;
  tipo: TipoDeAnexo;
  nome: string;
  /** Falso depois que o conteúdo venceu ou foi apagado: sobra só o nome. */
  guardado: boolean;
}

export interface Anexo extends AnexoNaTela {
  id: number;
  mensagem: number | null;
}

export type BlocoDeAnexo = BetaImageBlockParam | BetaRequestDocumentBlock;

export const MAX_ANEXOS = 5;
export const MAX_ARQUIVO = 5 * 1024 * 1024;
export const MAX_ARQUIVO_DE_TEXTO = 256 * 1024;
/** O conteúdo sai do banco depois disso, para as cópias de segurança não incharem. */
export const DIAS_GUARDADO = 30;
const MAX_NOME = 80;

/** Arquivo que ela não sabe ler ou que não chegou. A mensagem pode ir para a tela. */
export class AnexoRecusado extends Error {}

const LINHA = "SELECT id, chave, mensagem, tipo, nome, dados IS NOT NULL AS guardado FROM anexos";
type Linha = Omit<Anexo, "guardado"> & { guardado: number };
const montar = (l: Linha): Anexo => ({ ...l, guardado: l.guardado === 1 });

/** Fotos e arquivos mandados na conversa. */
export class Anexos {
  readonly #banco: Banco;

  constructor(banco: Banco) {
    this.#banco = banco;
  }

  /** Repetir a mesma chave é seguro: vale o que chegou primeiro. */
  guardar(chave: string, nome: string, dados: Uint8Array, quando: number): AnexoNaTela {
    const existente = this.#banco.um<Linha>(`${LINHA} WHERE chave = ?`, chave);
    if (existente) return naTela(montar(existente));
    const { tipo, conteudo } = reconhecer(dados);
    const limpo = nome.replace(/[\p{C}<>[\]"]/gu, " ").replace(/\s+/g, " ").trim().slice(-MAX_NOME) || tipo;
    this.#banco.rodar(
      "INSERT INTO anexos (chave, tipo, nome, dados, quando) VALUES (?, ?, ?, ?, ?)", chave, tipo, limpo, conteudo, quando,
    );
    return { chave, tipo, nome: limpo, guardado: true };
  }

  ligar(chaves: string[], mensagem: number): void {
    for (const chave of chaves) {
      const { mudou } = this.#banco.rodar(
        "UPDATE anexos SET mensagem = ? WHERE chave = ? AND mensagem IS NULL AND dados IS NOT NULL", mensagem, chave,
      );
      if (!mudou) throw new AnexoRecusado("Um arquivo se perdeu no caminho. Tenta de novo.");
    }
  }

  dasMensagens(mensagens: number[]): Map<number, Anexo[]> {
    const linhas = this.#banco.todos<Linha>(
      `${LINHA} WHERE mensagem IN (SELECT value FROM json_each(?)) ORDER BY id`, JSON.stringify(mensagens),
    );
    return Map.groupBy(linhas.map(montar), (a) => a.mensagem!);
  }

  porId(id: number): Anexo | undefined {
    const linha = this.#banco.um<Linha>(`${LINHA} WHERE id = ? AND mensagem IS NOT NULL`, id);
    return linha && montar(linha);
  }

  conteudo(chave: string): { tipo: TipoDeAnexo; dados: Uint8Array<ArrayBuffer> } | undefined {
    return this.#banco.um("SELECT tipo, dados FROM anexos WHERE chave = ? AND dados IS NOT NULL", chave);
  }

  /** O anexo no formato da API, ou nada se o conteúdo já não está guardado. */
  bloco({ chave, nome }: Anexo): BlocoDeAnexo | undefined {
    const achado = this.conteudo(chave);
    if (!achado) return undefined;
    const dados = Buffer.from(achado.dados);
    if (achado.tipo === "foto") {
      return { type: "image", source: { type: "base64", media_type: "image/jpeg", data: dados.toString("base64") } };
    }
    return {
      type: "document",
      title: nome,
      source: achado.tipo === "pdf"
        ? { type: "base64", media_type: "application/pdf", data: dados.toString("base64") }
        : { type: "text", media_type: "text/plain", data: dados.toString("utf8") },
    };
  }

  /** Apaga o conteúdo e deixa o nome, para a conversa continuar fazendo sentido. */
  apagar(chave: string): boolean {
    return this.#banco.rodar("UPDATE anexos SET dados = NULL WHERE chave = ? AND dados IS NOT NULL", chave).mudou > 0;
  }

  limpar(agora: number): void {
    this.#banco.rodar("UPDATE anexos SET dados = NULL WHERE dados IS NOT NULL AND quando < ?", agora - DIAS_GUARDADO * DIA);
    // Subiu, mas a mensagem nunca foi mandada.
    this.#banco.rodar("DELETE FROM anexos WHERE mensagem IS NULL AND quando < ?", agora - DIA);
  }
}

export const naTela = ({ chave, tipo, nome, guardado }: Anexo): AnexoNaTela => ({ chave, tipo, nome, guardado });

/** Decide pelo conteúdo: nome e tipo declarados não valem nada. A tela usa a mesma regra antes de mandar. */
export function reconhecer(dados: Uint8Array): { tipo: TipoDeAnexo; conteudo: Uint8Array } {
  const comeca = (...bytes: number[]) => bytes.every((b, i) => dados[i] === b);
  if (comeca(0xff, 0xd8, 0xff)) return { tipo: "foto", conteudo: dados };
  if (comeca(0x25, 0x50, 0x44, 0x46, 0x2d)) return { tipo: "pdf", conteudo: dados };
  if (!dados.length) throw new AnexoRecusado("Esse arquivo tá vazio.");
  if (dados.includes(0)) {
    throw new AnexoRecusado("Isso eu não sei ler. Me manda foto, PDF ou arquivo de texto; planilha, exporta em CSV.");
  }
  if (dados.length > MAX_ARQUIVO_DE_TEXTO) {
    throw new AnexoRecusado(`Texto comprido demais: leio até ${MAX_ARQUIVO_DE_TEXTO / 1024} KB.`);
  }
  let texto: string;
  try {
    texto = new TextDecoder("utf-8", { fatal: true }).decode(dados);
  } catch {
    texto = new TextDecoder("windows-1252").decode(dados); // Extrato de banco e planilha antiga em CSV.
  }
  return { tipo: "texto", conteudo: new TextEncoder().encode(texto) };
}
