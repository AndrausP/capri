import { useEffect, useState } from "react";
import { explicar } from "../api.ts";
import { Azulejos, Cabra, useCor } from "../pecas.tsx";
import { cadastrar, entrar, motivo } from "../sessao.ts";

/** Lê o convite e o tira do endereço, para não ficar no histórico nem ir parar em um print. */
function lerConvite(): string | null {
  const convite = new URLSearchParams(location.hash.slice(1)).get("convite");
  if (convite) history.replaceState(null, "", location.pathname);
  return convite;
}

const doInicio = lerConvite();

const rosto = /iPhone/.test(navigator.userAgent) ? " com Face ID" : "";

export function Entrar() {
  useCor("#1F45D8");
  const [convite, setConvite] = useState(doInicio);
  const [comConvite, setComConvite] = useState(Boolean(convite));
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);

  // Abrir o link com esta tela já aberta só troca o que vem depois do #, sem recarregar a página.
  useEffect(() => {
    const chegou = () => {
      const novo = lerConvite();
      if (!novo) return;
      setConvite(novo);
      setComConvite(true);
      setErro("");
    };
    addEventListener("hashchange", chegou);
    return () => removeEventListener("hashchange", chegou);
  }, []);

  async function ir() {
    setOcupado(true);
    setErro("");
    try {
      await (comConvite ? cadastrar(convite!) : entrar());
    } catch (e) {
      setErro(motivo(e) ?? explicar(e));
      setOcupado(false);
    }
  }

  return (
    <main className="entrar">
      <Azulejos quantos={9} />
      <div>
        <Cabra lado={96} />
        <h1>{comConvite ? "Oi, eu sou a Capri." : "Voltou, é?"}</h1>
        <p>{comConvite ? "Esse convite vale uma vez. Cria tua passkey nesse aparelho e só tu entra." : "Só o dono passa daqui."}</p>
        {erro && <p className="erro" role="alert">{erro}</p>}
        <button className="botao amarelo" disabled={ocupado} onClick={() => void ir()}>
          {comConvite ? "Criar minha passkey" : `Entrar${rosto}`}
        </button>
        {convite && (
          <button className="outro" disabled={ocupado} onClick={() => setComConvite(!comConvite)}>
            {comConvite ? "Já tenho passkey" : "Usar o convite"}
          </button>
        )}
      </div>
      <Azulejos quantos={9} />
    </main>
  );
}
