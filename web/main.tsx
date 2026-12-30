import "@fontsource-variable/bricolage-grotesque/wght.css";
import "@fontsource-variable/instrument-sans/wght.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { ir } from "./caminho.tsx";
import "./estilo.css";
import { fecharJanela } from "./janela.ts";
import { papo } from "./papo.ts";

const olho = window.visualViewport;
if (olho) {
  // O teclado do iPhone cobre a página em vez de encolher: a altura útil vem daqui.
  const medir = () => {
    const teclado = window.innerHeight - olho.height > 120;
    document.documentElement.style.setProperty("--altura", `${olho.height}px`);
    document.documentElement.classList.toggle("com-teclado", teclado);
    if (teclado) window.scrollTo(0, 0);
  };
  olho.addEventListener("resize", medir);
  medir();
}

if (location.pathname === "/atalho") {
  addEventListener("keydown", (e) => { if (e.key === "Escape") fecharJanela(); });
}

navigator.serviceWorker?.register("/sw.js").catch((erro) => console.warn("Sem service worker:", erro));
navigator.serviceWorker?.addEventListener("message", ({ data }: MessageEvent<{ tipo: string; destino?: string }>) => {
  if (data.tipo === "abrir" && data.destino) ir(data.destino);
  void papo.carregar();
});

createRoot(document.getElementById("raiz")!).render(<App />);
