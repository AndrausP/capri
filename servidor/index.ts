import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { serve } from "@hono/node-server";
import { Banco } from "../core/banco.ts";
import { Capri } from "../core/capri.ts";
import { relogioReal, Tempo } from "../core/tempo.ts";
import { criarApp } from "./app.ts";
import { lerConfig } from "./config.ts";
import { Deposito } from "./deposito.ts";
import { Google } from "./google.ts";
import { Login } from "./login.ts";
import { Pluggy } from "./pluggy.ts";
import { Push } from "./push.ts";
import { ligarRotina } from "./rotina.ts";

const PRAZO_PARA_SAIR = 25_000;

const config = lerConfig();
const banco = new Banco(config.banco);
const capri = new Capri({
  banco,
  tempo: new Tempo(config.fuso),
  cliente: config.temChaveApi ? new Anthropic() : null,
  modelo: config.modelo,
  tetoDolares: config.tetoDolares,
});
const login = new Login(banco, config.endereco, relogioReal);
const push = new Push(banco, capri.avisos, config.endereco, relogioReal);
const google = new Google(banco, capri.agenda, capri.tempo, config.endereco, relogioReal);
const pluggy = new Pluggy(banco, capri.dinheiro, capri.tempo, relogioReal);
const deposito = new Deposito(banco, capri.tempo, relogioReal);
const app = criarApp({ capri, login, push, google, pluggy, deposito, endereco: config.endereco });
const servidor = serve({ fetch: app.fetch, port: config.porta, hostname: config.escuta }, () => {
  console.log(`Capri no ar em ${config.endereco.origin} (porta ${config.porta}), com ${config.modelo} e teto de US$ ${config.tetoDolares} por mês.`);
  if (!config.temChaveApi) console.log("Falta a ANTHROPIC_API_KEY: o aplicativo abre, mas ela não conversa.");
  if (!login.temPasskey()) console.log(`Primeiro acesso, válido por 1 hora: ${login.convidar()}`);
});
const pararRotina = ligarRotina(capri, push, google, pluggy, deposito, join(config.pasta, "copias"));

let saindo = false;
async function sair(): Promise<void> {
  if (saindo) return;
  saindo = true;
  pararRotina();
  servidor.close();
  // Uma resposta pela metade já foi paga: espera ela terminar antes de fechar o banco.
  await Promise.race([capri.terminar(), new Promise((r) => setTimeout(r, PRAZO_PARA_SAIR))]);
  banco.fechar();
  process.exit(0);
}
process.on("SIGTERM", () => void sair());
process.on("SIGINT", () => void sair());
