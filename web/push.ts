import { api, Falha } from "./api.ts";

export type EstadoPush = "instalar" | "sem" | "negado" | "desligado" | "ligado";

const iphone = /iPhone|iPad/.test(navigator.userAgent);
const instalado = matchMedia("(display-mode: standalone)").matches;
/** No iPhone, aviso só existe para aplicativo que está na tela de início. */
export const faltaInstalar = iphone && !instalado;

export async function estadoPush(): Promise<EstadoPush> {
  if (faltaInstalar) return "instalar";
  const registro = await navigator.serviceWorker?.getRegistration();
  if (!registro || !("PushManager" in window)) return "sem";
  if (Notification.permission === "denied") return "negado";
  return await registro.pushManager.getSubscription() ? "ligado" : "desligado";
}

/** Precisa ser chamado direto do toque: o iPhone só mostra o pedido de permissão assim. */
export async function ligarPush(chave: string): Promise<EstadoPush> {
  if (await Notification.requestPermission() !== "granted") return estadoPush();
  try {
    await inscrever(chave);
  } catch (erro) {
    // Sem o servidor saber dela, a inscrição não serve, e a tela diria que os avisos estão ligados.
    await (await inscricaoAtual())?.unsubscribe();
    throw erro;
  }
  return "ligado";
}

export async function desligarPush(): Promise<void> {
  const inscricao = await inscricaoAtual();
  if (!inscricao) return;
  await api("POST", "/push/desligar", { endpoint: inscricao.endpoint });
  await inscricao.unsubscribe();
}

/** Ao abrir: garante que o servidor conhece a inscrição deste aparelho, que o sistema às vezes troca. */
export async function conferirPush(): Promise<void> {
  if (await estadoPush() !== "ligado") return;
  const { chavePush } = await api<{ chavePush: string }>("GET", "/puxoes");
  await inscrever(chavePush);
}

async function inscricaoAtual(): Promise<PushSubscription | null | undefined> {
  return (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
}

async function inscrever(chave: string): Promise<void> {
  const { pushManager } = (await navigator.serviceWorker.getRegistration())!;
  const applicationServerKey = Uint8Array.from(atob(chave.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  let inscricao = await pushManager.getSubscription();
  if (inscricao && !iguais(inscricao.options.applicationServerKey, applicationServerKey)) {
    await inscricao.unsubscribe();
    inscricao = null;
  }
  inscricao ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }).catch(() => {
    throw new Falha("O serviço de avisos do navegador não respondeu. Tenta de novo daqui a pouco.");
  });
  await api("POST", "/push", inscricao.toJSON());
}

function iguais(a: ArrayBuffer | null, b: Uint8Array): boolean {
  return a !== null && new Uint8Array(a).join() === b.join();
}
