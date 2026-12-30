"""Canal do Telegram por long polling: não exige domínio, porta aberta nem certificado."""
from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator

import httpx2

from ..banco import Banco
from . import ErroCanal

log = logging.getLogger(__name__)

ESPERA_POLLING_S = 50
TENTATIVAS = 3
# O limite do Telegram é 4096 unidades UTF-16; a folga cobre emojis, que ocupam duas.
TAMANHO_MAXIMO = 3500
CHAVE_OFFSET = "telegram_offset"


class ApiTelegram:
    def __init__(self, token: str, transporte: httpx2.AsyncBaseTransport | None = None):
        # O token faz parte da URL, então nenhuma exceção do httpx2 pode sair daqui com a mensagem.
        self._base = f"https://api.telegram.org/bot{token}"
        self._http = httpx2.AsyncClient(timeout=ESPERA_POLLING_S + 15, transport=transporte)

    async def fechar(self) -> None:
        await self._http.aclose()

    async def chamar(self, metodo: str, **parametros):
        for tentativa in range(1, TENTATIVAS + 1):
            espera = 2**tentativa
            try:
                resposta = await self._http.post(f"{self._base}/{metodo}", json=parametros)
                corpo = resposta.json()
            except (httpx2.HTTPError, ValueError) as erro:
                falha = f"{metodo}: {type(erro).__name__}"
            else:
                if corpo.get("ok"):
                    return corpo["result"]
                falha = f"{metodo}: {corpo.get('error_code')} {corpo.get('description')}"
                codigo = corpo.get("error_code", 0)
                if codigo == 429:
                    espera = corpo.get("parameters", {}).get("retry_after", espera)
                elif codigo < 500:
                    break
            if tentativa < TENTATIVAS:
                await asyncio.sleep(espera)
        raise ErroCanal(falha)


def dividir(texto: str, tamanho: int = TAMANHO_MAXIMO) -> list[str]:
    """Divide em partes que cabem numa mensagem, de preferência em quebra de linha ou espaço."""
    partes = []
    while len(texto) > tamanho:
        corte = max(texto.rfind("\n", 0, tamanho), texto.rfind(" ", 0, tamanho))
        if corte <= 0:
            corte = tamanho
        partes.append(texto[:corte].rstrip())
        texto = texto[corte:].lstrip()
    return [*partes, texto] if texto else partes


class Telegram:
    def __init__(self, api: ApiTelegram, usuario: int, banco: Banco):
        self.api = api
        self.usuario = usuario
        self.banco = banco

    async def receber(self) -> AsyncIterator[str | None]:
        while True:
            offset = int(self.banco.ler_estado(CHAVE_OFFSET) or 0)
            try:
                novidades = await self.api.chamar(
                    "getUpdates", offset=offset, timeout=ESPERA_POLLING_S,
                    allowed_updates=["message"],
                )
            except ErroCanal as erro:
                log.warning("sem contato com o Telegram (%s)", erro)
                await asyncio.sleep(10)
                continue
            for novidade in novidades:
                mensagem = novidade.get("message") or {}
                if self._e_da_dona(mensagem):
                    yield mensagem.get("text")
                self.banco.gravar_estado(CHAVE_OFFSET, str(novidade["update_id"] + 1))

    def _e_da_dona(self, mensagem: dict) -> bool:
        remetente = mensagem.get("from", {}).get("id")
        if remetente == self.usuario and mensagem.get("chat", {}).get("type") == "private":
            return True
        log.warning("mensagem ignorada: remetente %s não autorizado", remetente)
        return False

    async def enviar(self, texto: str) -> None:
        for parte in dividir(texto):
            await self.api.chamar("sendMessage", chat_id=self.usuario, text=parte)

    async def digitando(self) -> None:
        await self.api.chamar("sendChatAction", chat_id=self.usuario, action="typing")
