"""Dublês de teste: relógio controlado, canal em memória e API da Anthropic simulada.

A API é simulada no transporte HTTP, então o SDK de verdade monta cada requisição.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx2
import pytest
from anthropic import AsyncAnthropic

from capri.app import App
from capri.banco import Banco
from capri.canais import ErroCanal
from capri.cerebro import Cerebro
from capri.config import Config

FUSO = ZoneInfo("America/Sao_Paulo")


class Relogio:
    def __init__(self):
        self.agora = datetime(2027, 1, 6, 14, 30, tzinfo=FUSO)  # quarta-feira

    def __call__(self) -> datetime:
        return self.agora

    def avancar(self, **quanto) -> None:
        self.agora += timedelta(**quanto)


class CanalFalso:
    def __init__(self):
        self.entrada: list[str | None] = []
        self.enviadas: list[str] = []
        self.fora_do_ar = False

    async def receber(self):
        for texto in self.entrada:
            yield texto

    async def enviar(self, texto: str) -> None:
        if self.fora_do_ar:
            raise ErroCanal("sendMessage: ConnectError")
        self.enviadas.append(texto)

    async def digitando(self) -> None:
        if self.fora_do_ar:
            raise ErroCanal("sendChatAction: ConnectError")


class ApiFalsa:
    """Responde na ordem programada e guarda o corpo de cada requisição recebida."""

    def __init__(self):
        self.respostas: list[tuple[int, dict]] = []
        self.pedidos: list[dict] = []

    def texto(self, texto: str) -> None:
        self.parada("end_turn", [{"type": "text", "text": texto}])

    def ferramenta(self, *chamadas: tuple[str, dict]) -> None:
        base = len(self.respostas)
        self.parada("tool_use", [
            {"type": "thinking", "thinking": "", "signature": f"assinatura{base}"},
            *(
                {"type": "tool_use", "id": f"toolu_{base}_{i}", "name": nome, "input": entrada}
                for i, (nome, entrada) in enumerate(chamadas)
            ),
        ])

    def parada(self, motivo: str, conteudo: list[dict]) -> None:
        self.respostas.append((200, {
            "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-opus-5-6",
            "content": conteudo, "stop_reason": motivo, "stop_sequence": None,
            "usage": {"input_tokens": 100, "output_tokens": 20,
                      "cache_read_input_tokens": 50, "cache_creation_input_tokens": 0},
        }))

    def erro(self, codigo: int, tipo: str) -> None:
        corpo = {"type": "error", "error": {"type": tipo, "message": "falhou"}}
        self.respostas.append((codigo, corpo))

    def _atender(self, pedido: httpx2.Request) -> httpx2.Response:
        self.pedidos.append(json.loads(pedido.content))
        codigo, corpo = self.respostas.pop(0)
        return httpx2.Response(codigo, json=corpo)

    def cliente(self) -> AsyncAnthropic:
        http = httpx2.AsyncClient(transport=httpx2.MockTransport(self._atender))
        return AsyncAnthropic(api_key="chave-de-teste", http_client=http, max_retries=0)


@pytest.fixture
def relogio():
    return Relogio()


@pytest.fixture
def banco():
    banco = Banco(":memory:")
    yield banco
    banco.fechar()


@pytest.fixture
def config(tmp_path):
    return Config(
        telegram_token="123:segredo", telegram_usuario=42, modelo="claude-opus-5-6",
        dados=tmp_path, limite_diario=10,
    )


@pytest.fixture
def api():
    return ApiFalsa()


@pytest.fixture
def canal():
    return CanalFalso()


@pytest.fixture
def app(config, banco, canal, api, relogio):
    cerebro = Cerebro(config, banco, api.cliente(), relogio)
    return App(config, banco, canal, cerebro, relogio)
