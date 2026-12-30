import { createHash, createHmac } from "node:crypto";
import { NaoDa } from "../core/agenda.ts";
import type { Banco } from "../core/banco.ts";
import { DIA, HORA, type Relogio, type Tempo } from "../core/tempo.ts";
import { trancar } from "./copia.ts";

const PRAZO = 2 * 60_000;
/** Depois de uma falha, espera antes de tentar de novo. */
const ESPERA = HORA;
/** Sem cópia nova por este tempo, ela avisa. */
const ATRASO = 2 * DIA;

interface Chaves {
  /** Endereço do balde, sem barra no fim. */
  endereco: string;
  id: string;
  segredo: string;
  senha: string;
  desde: number;
}

interface Situacao {
  enviadaEm: number | null;
  problema: string | null;
}

/** Manda uma cópia trancada do banco por dia para um depósito compatível com S3. */
export class Deposito {
  readonly #banco: Banco;
  readonly #tempo: Tempo;
  readonly #relogio: Relogio;
  readonly #buscar: typeof fetch;
  #fila: Promise<unknown> = Promise.resolve();
  #falhouEm = -Infinity;

  constructor(banco: Banco, tempo: Tempo, relogio: Relogio, buscar: typeof fetch = fetch) {
    this.#banco = banco;
    this.#tempo = tempo;
    this.#relogio = relogio;
    this.#buscar = buscar;
  }

  /** O que a tela pode saber: nunca a chave nem a senha. */
  situacao() {
    const chaves = this.#chaves();
    return { ligado: chaves !== undefined, onde: chaves ? new URL(chaves.endereco).host : null, ...this.#situacao() };
  }

  quedas(): { chave: string; texto: string }[] {
    const chaves = this.#chaves();
    if (!chaves) return [];
    const { enviadaEm, problema } = this.#situacao();
    const ultima = enviadaEm ?? chaves.desde;
    if (!problema || this.#relogio() - ultima < ATRASO) return [];
    return [{ chave: `copia:${ultima}`, texto: `Faz mais de dois dias que tua cópia não sai do servidor. ${problema}` }];
  }

  /** Só guarda as chaves depois que a primeira cópia chega lá. */
  async ligar(endereco: string, id: string, segredo: string, senha: string): Promise<void> {
    const chaves: Chaves = { endereco: lerEndereco(endereco), id, segredo, senha, desde: this.#relogio() };
    if (!/^[\x21-\x7e]{3,200}$/.test(id)) throw new NaoDa("O ID da chave não parece certo. Copia de novo.");
    if (!/^[\x21-\x7e]{10,500}$/.test(segredo)) throw new NaoDa("O segredo da chave não parece certo. Copia de novo.");
    conferirSenha(senha);
    await this.#naVez(async () => {
      await this.#enviarOuExplicar(chaves);
      this.#banco.gravar("deposito_chaves", JSON.stringify(chaves));
      this.#anotar({ enviadaEm: this.#relogio(), problema: null });
    });
  }

  async desligar(): Promise<void> {
    await this.#naVez(() => this.#banco.apagar("deposito_chaves", "deposito_situacao"));
  }

  /** Manda a cópia do dia, se ainda não foi; `jaJa` manda outra por cima. */
  async sincronizar(jaJa = false): Promise<void> {
    await this.#naVez(async () => {
      const chaves = this.#chaves();
      if (!chaves) return;
      const agora = this.#relogio();
      const antes = this.#situacao();
      const jaFoi = antes.enviadaEm !== null && this.#tempo.dia(antes.enviadaEm) === this.#tempo.dia(agora);
      if (!jaJa && (jaFoi || this.#falhouEm + ESPERA > agora)) return;
      try {
        await this.#enviarOuExplicar(chaves);
        this.#anotar({ enviadaEm: agora, problema: null });
      } catch (erro) {
        this.#falhouEm = agora;
        if (!(erro instanceof NaoDa)) throw erro;
        this.#anotar({ ...antes, problema: erro.message });
        if (jaJa) throw erro;
      }
    });
  }

  async #enviarOuExplicar(chaves: Chaves): Promise<void> {
    const corpo = trancar(this.#banco.copia(), chaves.senha);
    // O nome gira pelo dia do mês: guarda um mês de cópias sem precisar de licença para apagar.
    const url = new URL(`${chaves.endereco}/capri-dia-${this.#tempo.dia(this.#relogio()).slice(8)}.capri`);
    const cabecalhos = {
      "x-amz-content-sha256": createHash("sha256").update(corpo).digest("hex"),
      "x-amz-date": new Date(this.#relogio() * 1000).toISOString().replace(/[-:]|\.\d{3}/g, ""),
    };
    let r: Response;
    try {
      r = await this.#buscar(url, {
        method: "PUT",
        headers: { ...cabecalhos, authorization: assinar("PUT", url, cabecalhos, chaves, regiaoDe(url)) },
        body: new Uint8Array(corpo),
        redirect: "error",
        signal: AbortSignal.timeout(PRAZO),
      });
    } catch (erro) {
      console.error("O depósito não respondeu:", erro);
      throw new NaoDa("O depósito não respondeu. Confere o endereço ou tenta de novo daqui a pouco.");
    }
    const resposta = await r.text().catch(() => "");
    if (r.ok) return;
    const codigo = /<Code>(\w{1,60})<\/Code>/.exec(resposta)?.[1] ?? "";
    console.error(`O depósito respondeu ${r.status} ${codigo}`);
    if (r.status === 404) throw new NaoDa("Não achei esse balde. Confere o endereço.");
    if (r.status === 401 || r.status === 403) {
      throw new NaoDa("O depósito recusou a chave. Confere se ela pode gravar nesse balde.");
    }
    throw new NaoDa(`O depósito não aceitou a cópia (erro ${r.status}).`);
  }

  #naVez<T>(trabalho: () => T | Promise<T>): Promise<T> {
    const vez = this.#fila.then(trabalho);
    this.#fila = vez.catch(() => {});
    return vez;
  }

  #chaves(): Chaves | undefined {
    const texto = this.#banco.ler("deposito_chaves");
    return texto === undefined ? undefined : JSON.parse(texto) as Chaves;
  }

  #situacao(): Situacao {
    const texto = this.#banco.ler("deposito_situacao");
    return texto === undefined ? { enviadaEm: null, problema: null } : JSON.parse(texto) as Situacao;
  }

  #anotar(situacao: Situacao): void {
    this.#banco.gravar("deposito_situacao", JSON.stringify(situacao));
  }
}

export function conferirSenha(senha: string): void {
  if (senha.length < 12 || senha.length > 200) throw new NaoDa("A senha da cópia precisa ter pelo menos 12 caracteres.");
}

function lerEndereco(texto: string): string {
  const url = URL.parse(texto.includes("://") ? texto : `https://${texto}`);
  const local = url?.hostname === "localhost" || url?.hostname === "127.0.0.1";
  if (!url || (url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password || url.search || url.hash
    || !/^[\w./-]*$/.test(url.pathname)) {
    throw new NaoDa("O endereço do balde começa com https:// e não tem nada depois do nome dele.");
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/** AWS e Backblaze põem a região no endereço; o Cloudflare R2 usa "auto". */
function regiaoDe({ hostname }: URL): string {
  if (hostname.endsWith(".r2.cloudflarestorage.com")) return "auto";
  return /(?:^|\.)s3[.-]([a-z0-9-]+)\.(?:amazonaws|backblazeb2)\.com$/.exec(hostname)?.[1] ?? "us-east-1";
}

/** Assinatura AWS versão 4, para pedidos sem parâmetros no endereço. */
export function assinar(
  metodo: string, url: URL, cabecalhos: Record<string, string>, chave: { id: string; segredo: string }, regiao: string,
): string {
  const assinados = Object.entries({ ...cabecalhos, host: url.host }).sort(([a], [b]) => (a < b ? -1 : 1));
  const nomes = assinados.map(([nome]) => nome).join(";");
  const quando = cabecalhos["x-amz-date"]!;
  const partes = [quando.slice(0, 8), regiao, "s3", "aws4_request"];
  const pedido = [
    metodo, url.pathname, "", ...assinados.map(([nome, valor]) => `${nome}:${valor}`), "", nomes, cabecalhos["x-amz-content-sha256"],
  ].join("\n");
  const texto = ["AWS4-HMAC-SHA256", quando, partes.join("/"), createHash("sha256").update(pedido).digest("hex")].join("\n");
  const selo = (com: string | Buffer, dado: string) => createHmac("sha256", com).update(dado).digest();
  const assinatura = selo(partes.reduce<string | Buffer>(selo, `AWS4${chave.segredo}`), texto).toString("hex");
  return `AWS4-HMAC-SHA256 Credential=${chave.id}/${partes.join("/")},SignedHeaders=${nomes},Signature=${assinatura}`;
}
