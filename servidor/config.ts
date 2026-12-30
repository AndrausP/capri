import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { MODELOS } from "../core/precos.ts";

export interface Config {
  /** Endereço que aparece no navegador. A passkey fica presa a ele. */
  endereco: URL;
  porta: number;
  /** Interface de rede. Por padrão só esta máquina: quem fala com a internet é o proxy com HTTPS. */
  escuta: string;
  pasta: string;
  banco: string;
  modelo: string;
  tetoDolares: number;
  fuso: string;
  temChaveApi: boolean;
}

/** Lê o ambiente, completado pelo arquivo capri.env da pasta de dados, se existir. */
export function lerConfig(): Config {
  const pasta = process.env.CAPRI_PASTA || join(homedir(), ".capri");
  const arquivo = join(pasta, "capri.env");
  if (existsSync(arquivo)) process.loadEnvFile(arquivo);
  const env = process.env;

  const porta = numero("CAPRI_PORTA", env.CAPRI_PORTA, 8787);
  const texto = env.CAPRI_ENDERECO || `http://localhost:${porta}`;
  if (!URL.canParse(texto)) throw new Error(`CAPRI_ENDERECO inválido: ${texto}`);
  const endereco = new URL(texto);
  if (endereco.protocol !== "https:" && endereco.hostname !== "localhost") {
    throw new Error("CAPRI_ENDERECO precisa ser https:// (só localhost aceita http). Sem isso não há passkey nem aviso.");
  }

  const modelo = env.CAPRI_MODELO || "claude-opus-5-6";
  if (!MODELOS.includes(modelo)) {
    throw new Error(`CAPRI_MODELO sem preço na tabela, então o teto não funcionaria. Use um destes: ${MODELOS.join(", ")}`);
  }
  return {
    endereco,
    porta,
    escuta: env.CAPRI_ESCUTA || "127.0.0.1",
    pasta,
    banco: join(pasta, "capri.db"),
    modelo,
    tetoDolares: numero("CAPRI_TETO_USD", env.CAPRI_TETO_USD, 10),
    fuso: env.CAPRI_FUSO || "America/Sao_Paulo",
    temChaveApi: Boolean(env.ANTHROPIC_API_KEY),
  };
}

function numero(nome: string, texto: string | undefined, padrao: number): number {
  if (!texto) return padrao;
  const valor = Number(texto);
  if (!Number.isFinite(valor) || valor <= 0) throw new Error(`${nome} precisa ser um número maior que zero.`);
  return valor;
}
