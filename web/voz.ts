import { useSyncExternalStore } from "react";
import { Falha } from "./api.ts";

const GUARDADO = "capri-voz";
const ouvintes = new Set<() => void>();
const ligada = () => localStorage.getItem(GUARDADO) === "sim";

/** Só vozes instaladas no aparelho: as outras mandam o texto para o servidor de quem fez o navegador. */
function escolherVoz(): SpeechSynthesisVoice | undefined {
  const daqui = speechSynthesis.getVoices().filter((v) => v.localService && /^pt/i.test(v.lang));
  const brasileiras = daqui.filter((v) => /^pt.br/i.test(v.lang));
  // Nomes das vozes femininas do iPhone e do Windows.
  return brasileiras.find((v) => /luciana|maria|francisca/i.test(v.name)) ?? brasileiras[0] ?? daqui[0];
}

/** A lista chega aos poucos, algum tempo depois da primeira vez que alguém a pede. */
async function esperarVoz(): Promise<SpeechSynthesisVoice | undefined> {
  const prazo = Date.now() + 5000;
  while (!escolherVoz() && Date.now() < prazo) await new Promise((r) => setTimeout(r, 100));
  return escolherVoz();
}

function falar(texto: string): void {
  const voz = escolherVoz();
  if (!voz) return;
  const fala = new SpeechSynthesisUtterance(texto);
  fala.voice = voz;
  fala.lang = voz.lang;
  speechSynthesis.speak(fala);
}

const existe = "speechSynthesis" in window;
// Pede a lista já na abertura: quem volta com a voz ligada não perde a primeira resposta.
if (existe) speechSynthesis.getVoices();

export const voz = {
  existe,

  /** Chamar dentro do toque: o iPhone só solta a voz depois de uma fala que nasceu de um toque. */
  async alternar(): Promise<void> {
    speechSynthesis.cancel();
    if (ligada()) localStorage.removeItem(GUARDADO);
    else {
      speechSynthesis.speak(new SpeechSynthesisUtterance(""));
      if (!(await esperarVoz())) throw new Falha("Esse aparelho não tem voz em português instalada.");
      localStorage.setItem(GUARDADO, "sim");
      falar("Tá, agora eu falo.");
    }
    for (const avisar of ouvintes) avisar();
  },

  /** Ao mandar mensagem: cala a resposta anterior e aproveita o toque para liberar a próxima. */
  preparar(): void {
    if (!existe || !ligada()) return;
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(""));
  },

  ler(texto: string): void {
    if (existe && ligada() && texto) falar(texto);
  },

  calar(): void {
    if (existe) speechSynthesis.cancel();
  },
};

export const useVozLigada = (): boolean => useSyncExternalStore(
  (avisar) => {
    ouvintes.add(avisar);
    return () => ouvintes.delete(avisar);
  },
  ligada,
);
