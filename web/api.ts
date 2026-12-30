import { useCallback, useEffect, useRef, useState } from "react";

/** Erro que o servidor explicou. O texto pode ir para a tela. */
export class Falha extends Error {}

export const SEM_REDE = "Não consegui falar com o servidor.";
export const explicar = (erro: unknown) => (erro instanceof Falha ? erro.message : SEM_REDE);

let aoPerderSessao = () => {};
export function quandoPerderSessao(fazer: () => void): void {
  aoPerderSessao = fazer;
}

export async function pedir(metodo: string, caminho: string, corpo?: unknown, signal?: AbortSignal): Promise<Response> {
  const arquivo = corpo instanceof Blob;
  const resposta = await fetch(`/api${caminho}`, {
    method: metodo,
    headers: corpo === undefined ? {} : { "Content-Type": arquivo ? "application/octet-stream" : "application/json" },
    body: corpo === undefined ? null : arquivo ? corpo : JSON.stringify(corpo),
    signal: signal ?? null,
  });
  if (resposta.ok) return resposta;
  if (resposta.status === 401) aoPerderSessao();
  const { erro } = await resposta.json().catch(() => ({ erro: undefined })) as { erro?: string };
  // Sem explicação, quem respondeu foi o caminho até o servidor (proxy, túnel), não a Capri.
  throw erro ? new Falha(erro) : new Error(`HTTP ${resposta.status}`);
}

export async function api<T = unknown>(metodo: string, caminho: string, corpo?: unknown): Promise<T> {
  return (await pedir(metodo, caminho, corpo)).json() as Promise<T>;
}

const guardados = new Map<string, unknown>();
export const esquecerTudo = () => guardados.clear();

/** Dados de uma tela: mostra na hora o que já tinha e busca de novo ao abrir, ao voltar e a cada minuto. */
export function useDados<T>(caminho: string) {
  const [dados, setDados] = useState(guardados.get(caminho) as T | undefined);
  const [erro, setErro] = useState("");
  const vez = useRef(0);

  const mudar = useCallback((novo: T) => {
    vez.current++; // Uma busca que já saiu traria o valor velho de volta.
    guardados.set(caminho, novo);
    setDados(novo);
  }, [caminho]);

  const buscar = useCallback(async () => {
    const minha = ++vez.current;
    try {
      const novo = await api<T>("GET", caminho);
      if (minha !== vez.current) return;
      guardados.set(caminho, novo);
      setDados(novo);
      setErro("");
    } catch (e) {
      if (minha === vez.current) setErro(explicar(e));
    }
  }, [caminho]);

  useEffect(() => {
    const seVisivel = () => void (document.visibilityState === "visible" && buscar());
    void buscar();
    document.addEventListener("visibilitychange", seVisivel);
    const relogio = setInterval(seVisivel, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", seVisivel);
      clearInterval(relogio);
    };
  }, [buscar]);

  return { dados, erro, buscar, mudar };
}
