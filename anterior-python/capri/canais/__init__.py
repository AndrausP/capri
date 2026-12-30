"""Contrato de um canal de mensagens. O resto do sistema só conhece esta interface.

Um canal atende uma única pessoa, a dona da assistente, e descarta mensagem de qualquer outra.
"""
from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Protocol


class ErroCanal(Exception):
    """Falha de envio ou recebimento. A mensagem nunca contém credencial."""


class Canal(Protocol):
    def receber(self) -> AsyncIterator[str | None]:
        """Entrega o texto de cada mensagem da dona, ou None se não for texto.

        A mensagem só é dada como lida quando quem consome pede a próxima.
        """
        ...

    async def enviar(self, texto: str) -> None: ...

    async def digitando(self) -> None: ...
