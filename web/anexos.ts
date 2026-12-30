import { AnexoRecusado, MAX_ARQUIVO, reconhecer, type AnexoNaTela, type TipoDeAnexo } from "../core/anexos.ts";
import { Falha, pedir } from "./api.ts";

/** Maior lado que o modelo aproveita sem cobrar mais por isso. */
const LADO = 1568;
const PRAZO_PARA_SUBIR = 120_000;

/** Anexo que ainda está no aparelho. */
export interface AnexoNovo extends AnexoNaTela {
  corpo: Blob;
  subiu: boolean;
  /** Miniatura, só para foto. */
  url?: string;
}

export const ACEITOS = "image/*,application/pdf,.pdf,text/*,.txt,.csv,.md,.ofx";

export async function preparar(arquivo: File): Promise<AnexoNovo> {
  const base = { chave: crypto.randomUUID(), nome: arquivo.name, guardado: true, subiu: false };
  if (/^image\//.test(arquivo.type) || /\.hei[cf]$/i.test(arquivo.name)) {
    const corpo = await encolher(arquivo);
    return { ...base, tipo: "foto", corpo, url: URL.createObjectURL(corpo) };
  }
  if (arquivo.size > MAX_ARQUIVO) throw new Falha(`${arquivo.name} passa de ${MAX_ARQUIVO / 1024 ** 2} MB.`);
  return { ...base, tipo: await tipoDe(arquivo), corpo: arquivo };
}

async function tipoDe(arquivo: File): Promise<TipoDeAnexo> {
  try {
    return reconhecer(new Uint8Array(await arquivo.arrayBuffer())).tipo;
  } catch (e) {
    throw new Falha(e instanceof AnexoRecusado ? e.message : `Não consegui abrir ${arquivo.name}.`);
  }
}

/** Redesenhar a foto diminui o envio e deixa para trás o lugar e a data que a câmera grava nela. */
async function encolher(arquivo: File): Promise<Blob> {
  const url = URL.createObjectURL(arquivo);
  try {
    const foto = new Image();
    foto.src = url;
    await foto.decode();
    const escala = Math.min(1, LADO / Math.max(foto.naturalWidth, foto.naturalHeight));
    const quadro = document.createElement("canvas");
    quadro.width = Math.max(1, Math.round(foto.naturalWidth * escala));
    quadro.height = Math.max(1, Math.round(foto.naturalHeight * escala));
    const pincel = quadro.getContext("2d")!;
    pincel.fillStyle = "#fff"; // JPEG não tem transparência.
    pincel.fillRect(0, 0, quadro.width, quadro.height);
    pincel.drawImage(foto, 0, 0, quadro.width, quadro.height);
    const corpo = await new Promise<Blob | null>((pronto) => quadro.toBlob(pronto, "image/jpeg", 0.85));
    if (!corpo) throw new Error("A foto não virou JPEG");
    return corpo;
  } catch {
    throw new Falha(`Não consegui abrir ${arquivo.name}.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function subir(anexo: AnexoNovo): Promise<void> {
  if (anexo.subiu) return;
  await pedir("PUT", `/anexos/${anexo.chave}?nome=${encodeURIComponent(anexo.nome)}`, anexo.corpo, AbortSignal.timeout(PRAZO_PARA_SUBIR));
  anexo.subiu = true;
}

export const eNovo = (anexo: AnexoNaTela): anexo is AnexoNovo => "corpo" in anexo;

export function soltar(anexos: AnexoNaTela[]): void {
  for (const a of anexos) if (eNovo(a) && a.url) URL.revokeObjectURL(a.url);
}
