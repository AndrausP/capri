"""Junta canal, cérebro e banco em dois laços: um atende mensagens, o outro entrega lembretes."""
from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable
from datetime import datetime, timedelta

import anthropic

from .banco import Banco
from .canais import Canal, ErroCanal
from .cerebro import Cerebro, LimiteDiario, SemResposta
from .config import Config
from .tempo import por_extenso

log = logging.getLogger(__name__)

INTERVALO_LEMBRETES_S = 10
INTERVALO_DIGITANDO_S = 4
TOLERANCIA_ATRASO = timedelta(minutes=5)

SO_TEXTO = "Por enquanto eu só leio texto. Escreve aí que eu resolvo."
LIMITE = "Bati o teto de uso de hoje, então só volto a conversar amanhã. Os lembretes continuam."
FALHA = "Deu ruim aqui e não consegui responder ({motivo}). Manda de novo daqui a pouco."


class App:
    def __init__(
        self, config: Config, banco: Banco, canal: Canal, cerebro: Cerebro,
        relogio: Callable[[], datetime],
    ):
        self.config = config
        self.banco = banco
        self.canal = canal
        self.cerebro = cerebro
        self.relogio = relogio

    async def rodar(self) -> None:
        async with asyncio.TaskGroup() as grupo:
            grupo.create_task(self.ouvir())
            grupo.create_task(self.vigiar_lembretes())

    async def ouvir(self) -> None:
        async for texto in self.canal.receber():
            try:
                await self.atender(texto)
            except Exception:  # uma mensagem com problema não pode derrubar o serviço
                log.exception("falha ao atender mensagem")

    async def atender(self, texto: str | None) -> None:
        if texto is None:
            await self.canal.enviar(SO_TEXTO)
            return
        self.banco.salvar_mensagem("user", texto, self.relogio())
        try:
            async with self._digitando():
                resposta = await self.cerebro.responder()
        except LimiteDiario:
            await self.canal.enviar(LIMITE)
            return
        except (SemResposta, anthropic.APIError) as erro:
            motivo = str(erro) if isinstance(erro, SemResposta) else type(erro).__name__
            log.error("modelo não respondeu: %s", erro)
            await self.canal.enviar(FALHA.format(motivo=motivo))
            return
        self.banco.salvar_mensagem("assistant", resposta, self.relogio())
        await self.canal.enviar(resposta)

    @contextlib.asynccontextmanager
    async def _digitando(self):
        async def repetir():
            with contextlib.suppress(ErroCanal):  # o aviso é enfeite: se falhar, segue sem ele
                while True:
                    await self.canal.digitando()
                    await asyncio.sleep(INTERVALO_DIGITANDO_S)

        tarefa = asyncio.create_task(repetir())
        try:
            yield
        finally:
            tarefa.cancel()
            await asyncio.wait([tarefa])

    async def vigiar_lembretes(self) -> None:
        while True:
            try:
                await self.entregar_lembretes()
            except Exception:
                log.exception("falha ao entregar lembretes")
            await asyncio.sleep(INTERVALO_LEMBRETES_S)

    async def entregar_lembretes(self) -> None:
        """Entrega os vencidos. O que falhar continua pendente e é tentado na próxima volta."""
        agora = self.relogio()
        for lembrete in self.banco.lembretes_pendentes(ate=agora):
            texto = f"⏰ Lembrete: {lembrete.texto}"
            if agora - lembrete.quando > TOLERANCIA_ATRASO:
                previsto = por_extenso(lembrete.quando.astimezone(self.config.fuso))
                texto += f"\n(Era para {previsto}. Eu estava fora do ar, foi mal.)"
            await self.canal.enviar(texto)
            self.banco.encerrar_lembrete(lembrete.id, "entregue")
            self.banco.salvar_mensagem("assistant", texto, agora)
