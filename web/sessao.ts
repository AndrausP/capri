import { startAuthentication, startRegistration, WebAuthnError } from "@simplewebauthn/browser";
import { api, esquecerTudo, quandoPerderSessao } from "./api.ts";
import { ir } from "./caminho.tsx";
import { papo } from "./papo.ts";
import { desligarPush } from "./push.ts";

type Opcoes = Parameters<typeof startAuthentication>[0]["optionsJSON"];
type OpcoesDeCadastro = Parameters<typeof startRegistration>[0]["optionsJSON"];

const DO_ATALHO = "/entrar?de=atalho";

quandoPerderSessao(limpar);

function limpar(): void {
  esquecerTudo();
  papo.esquecer();
  if (location.pathname !== "/entrar") ir(location.pathname === "/atalho" ? DO_ATALHO : "/entrar", true);
}

/** Quem veio da barra do PC volta para ela. */
const chegar = () => ir(location.pathname + location.search === DO_ATALHO ? "/atalho" : "/", true);

export async function entrar(): Promise<void> {
  const resposta = await startAuthentication({ optionsJSON: await api<Opcoes>("POST", "/entrar/opcoes", {}) });
  await api("POST", "/entrar", resposta);
  chegar();
}

export async function cadastrar(convite: string): Promise<void> {
  const optionsJSON = await api<OpcoesDeCadastro>("POST", "/cadastro/opcoes", { convite });
  await api("POST", "/cadastro", { convite, resposta: await startRegistration({ optionsJSON }) });
  chegar();
}

export async function sair(): Promise<void> {
  // Sem isso, um aparelho que não é mais dele continuaria recebendo os avisos.
  await desligarPush();
  await api("POST", "/sair", {});
  limpar();
}

/** Texto para quando a passkey não vai; null se o erro não foi dela. */
export function motivo(erro: unknown): string | null {
  if (erro instanceof WebAuthnError && erro.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") return "Esse aparelho já tem passkey. É só entrar.";
  if (erro instanceof Error && (erro.name === "NotAllowedError" || erro.name === "AbortError")) return "Cancelou ou demorou demais. Tenta de novo.";
  if (erro instanceof WebAuthnError) return "Esse navegador não conseguiu usar a passkey.";
  return null;
}
