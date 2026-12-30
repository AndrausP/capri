import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { MODELOS } from "../core/precos.ts";
import { lerConfig } from "./config.ts";
import { conversar, Desistencia, type Terminal } from "./pergunta.ts";

// Uso: npm run chave   (guarda a chave da API, o modelo e o teto em capri.env)
function sair(motivo: string): never {
  throw new Desistencia(motivo);
}

async function configurar({ perguntar }: Terminal): Promise<void> {
  const config = lerConfig();
  const chave = (await perguntar("Chave da API do Claude (não aparece na tela): ", true)).trim();
  if (!/^[\w-]{20,}$/.test(chave)) sair("Isso não parece uma chave da API. Nada foi gravado.");

  MODELOS.forEach((m, i) => console.log(`  ${i + 1}. ${m}`));
  const numero = await perguntar(`Modelo (Enter mantém ${config.modelo}): `);
  const modelo = numero ? MODELOS[Number(numero) - 1] : config.modelo;
  if (!modelo) sair(`Escolha de 1 a ${MODELOS.length}. Nada foi gravado.`);

  const valor = await perguntar(`Teto por mês em dólares (Enter mantém ${config.tetoDolares}): `);
  const teto = valor ? Number(valor.replace(",", ".")) : config.tetoDolares;
  if (!Number.isFinite(teto) || teto <= 0) sair("O teto precisa ser um número maior que zero. Nada foi gravado.");

  try {
    // Consultar o modelo não gera resposta, então não custa nada.
    await new Anthropic({ apiKey: chave, maxRetries: 1, timeout: 15_000 }).models.retrieve(modelo);
  } catch (erro) {
    if (erro instanceof Anthropic.AuthenticationError) sair("A API recusou essa chave. Nada foi gravado.");
    if (erro instanceof Anthropic.PermissionDeniedError || erro instanceof Anthropic.NotFoundError) {
      sair(`Essa chave não tem acesso ao ${modelo}. Nada foi gravado.`);
    }
    sair(`Não deu para testar a chave agora. Nada foi gravado. ${erro instanceof Error ? erro.message : ""}`);
  }

  const arquivo = join(config.pasta, "capri.env");
  const novas = { ANTHROPIC_API_KEY: chave, CAPRI_MODELO: modelo, CAPRI_TETO_USD: String(teto) };
  const outras = (existsSync(arquivo) ? readFileSync(arquivo, "utf8") : "").split(/\r?\n/)
    .filter((l) => l.trim() && !Object.keys(novas).some((nome) => new RegExp(`^\\s*(export\\s+)?${nome}\\s*=`).test(l)));
  mkdirSync(config.pasta, { recursive: true, mode: 0o700 });
  writeFileSync(arquivo, [...outras, ...Object.entries(novas).map(([nome, v]) => `${nome}=${v}`), ""].join("\n"), { mode: 0o600 });
  console.log(`Chave aceita e guardada em ${arquivo}. Agora: npm run build e npm start.`);
}

await conversar(configurar);
