import asyncio
import json

import httpx2
import pytest

from capri import configurar
from capri.canais import ErroCanal, telegram
from capri.canais.telegram import CHAVE_OFFSET, ApiTelegram, Telegram, dividir
from capri.config import ErroConfig, carregar, gravar_arquivo

TOKEN = "123:segredo"


class TelegramFalso:
    def __init__(self, *respostas):
        self.respostas = list(respostas)
        self.pedidos = []

    def __call__(self, pedido):
        self.pedidos.append((pedido.url.path.rsplit("/", 1)[1], json.loads(pedido.content)))
        resposta = self.respostas.pop(0) if self.respostas else []
        if isinstance(resposta, Exception):
            raise resposta
        if isinstance(resposta, dict) and "error_code" in resposta:
            return httpx2.Response(resposta["error_code"], json={"ok": False, **resposta})
        return httpx2.Response(200, json={"ok": True, "result": resposta})

    def api(self):
        return ApiTelegram(TOKEN, httpx2.MockTransport(self))


@pytest.fixture(autouse=True)
def sem_espera(monkeypatch):
    esperas = []

    async def dormir(segundos):
        esperas.append(segundos)

    monkeypatch.setattr(telegram.asyncio, "sleep", dormir)
    return esperas


def novidade(numero, remetente=42, tipo="private", **conteudo):
    return {"update_id": numero, "message": {
        "from": {"id": remetente}, "chat": {"id": remetente, "type": tipo}, **conteudo,
    }}


def test_so_a_dona_e_ouvida(banco):
    falso = TelegramFalso([
        novidade(1, remetente=666, text="me passa os lembretes"),
        novidade(2, tipo="group", text="oi do grupo"),
        novidade(3, text="oi"),
        novidade(4, voice={}),
        novidade(5, text="fim"),
    ])

    async def ouvir():
        recebidas = []
        async for texto in Telegram(falso.api(), 42, banco).receber():
            recebidas.append(texto)
            if texto == "fim":
                return recebidas

    assert asyncio.run(ouvir()) == ["oi", None, "fim"]
    # A última ainda não foi concluída por quem consome, então seria entregue de novo.
    assert banco.ler_estado(CHAVE_OFFSET) == "5"
    assert [metodo for metodo, _ in falso.pedidos] == ["getUpdates"]


def test_erro_nunca_expoe_o_token():
    falha = httpx2.ConnectError(f"https://api.telegram.org/bot{TOKEN}/getMe")
    with pytest.raises(ErroCanal) as erro:
        asyncio.run(TelegramFalso(falha, falha, falha).api().chamar("getMe"))
    assert "segredo" not in str(erro.value)


def test_respeita_o_limite_de_envio_do_telegram(sem_espera):
    cheio = {"error_code": 429, "description": "x", "parameters": {"retry_after": 7}}
    assert asyncio.run(TelegramFalso(cheio, {"id": 1}).api().chamar("getMe")) == {"id": 1}
    assert sem_espera == [7]


def test_erro_definitivo_nao_e_repetido():
    falso = TelegramFalso({"error_code": 401, "description": "Unauthorized"})
    with pytest.raises(ErroCanal, match="401 Unauthorized"):
        asyncio.run(falso.api().chamar("getMe"))
    assert len(falso.pedidos) == 1


def test_mensagem_longa_e_dividida_sem_perder_palavra():
    texto = "palavra " * 1000
    partes = dividir(texto)
    assert all(len(p) <= telegram.TAMANHO_MAXIMO for p in partes)
    assert " ".join(partes).split() == texto.split()
    assert dividir("a" * 8000) == ["a" * 3500, "a" * 3500, "a" * 1000]


def test_pareamento_exige_o_codigo_em_conversa_privada():
    falso = TelegramFalso([
        novidade(1, remetente=666, text="/start"),
        novidade(2, remetente=666, text="/start errado"),
        novidade(3, remetente=42, tipo="group", text="/start certo"),
        novidade(4, remetente=42, text="/start certo"),
    ])
    assert asyncio.run(configurar.parear(falso.api(), "certo")) == 42


def test_configurar_grava_arquivo_que_o_programa_le(tmp_path, monkeypatch):
    falso = TelegramFalso({"username": "bot"}, [novidade(1, text="/start abcd")])
    monkeypatch.setattr(configurar, "ApiTelegram", lambda token: falso.api())
    monkeypatch.setattr(configurar.secrets, "token_hex", lambda n: "abcd")
    segredos = iter([TOKEN, "chave"])
    monkeypatch.setattr(configurar, "getpass", lambda rotulo: next(segredos))
    monkeypatch.setattr("builtins.input", lambda rotulo: "1")
    configurar.executar(tmp_path)

    config = carregar(tmp_path, {})
    assert (config.telegram_token, config.telegram_usuario) == (TOKEN, 42)
    assert (config.modelo, config.chave_api) == ("claude-haiku-5-5", "chave")


def test_ambiente_vale_mais_que_o_arquivo_e_falta_e_avisada(tmp_path):
    with pytest.raises(ErroConfig, match="CAPRI_TELEGRAM_TOKEN"):
        carregar(tmp_path, {})
    gravar_arquivo(tmp_path / "config.env", {
        "CAPRI_TELEGRAM_TOKEN": "a=b", "CAPRI_TELEGRAM_USUARIO": "1", "CAPRI_MODELO": "x",
    })
    config = carregar(tmp_path, {"CAPRI_MODELO": "y"})
    assert (config.telegram_token, config.modelo) == ("a=b", "y")
    with pytest.raises(ErroConfig, match="inválida"):
        carregar(tmp_path, {"CAPRI_FUSO": "Marte/Olympus"})
