"""Laço do agente: manda a conversa ao modelo, executa as ferramentas pedidas e repete até a resposta.

Entre um turno e outro só o texto da conversa é reaproveitado. Dentro de um turno, a lista de
mensagens só cresce e o `system` não muda, porque a API recusa blocos de raciocínio devolvidos
depois de uma alteração no que veio antes deles.
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

from anthropic import AsyncAnthropic

from .banco import Banco
from .config import Config
from .ferramentas import DEFINICOES, ErroFerramenta, Ferramentas
from .tempo import por_extenso

log = logging.getLogger(__name__)

PERSONA = (Path(__file__).parent / "persona.md").read_text(encoding="utf-8")
MAX_PASSOS = 8
MAX_MEMORIAS = 200


class LimiteDiario(Exception):
    pass


class SemResposta(Exception):
    pass


class Cerebro:
    def __init__(
        self, config: Config, banco: Banco, cliente: AsyncAnthropic, relogio: Callable[[], datetime]
    ):
        self.config = config
        self.banco = banco
        self.cliente = cliente
        self.relogio = relogio
        self.ferramentas = Ferramentas(banco, config.fuso, relogio)

    async def responder(self) -> str:
        """Responde à conversa gravada no banco, cuja última mensagem é a do usuário."""
        hoje = self.relogio().astimezone(self.config.fuso)
        inicio_do_dia = hoje.replace(hour=0, minute=0, second=0, microsecond=0)
        if self.banco.chamadas_desde(inicio_do_dia) >= self.config.limite_diario:
            raise LimiteDiario

        sistema = self._sistema()
        mensagens = self._conversa()
        for _ in range(MAX_PASSOS):
            resposta = await self.cliente.beta.messages.create(
                model=self.config.modelo,
                max_tokens=16000,
                system=sistema,
                tools=DEFINICOES,
                messages=mensagens,
                output_config={"effort": self.config.esforco},
                cache_control={"type": "ephemeral"},
                # Pedido recusado por engano é refeito em outro modelo, quando houver um indicado.
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            )
            self._registrar_uso(resposta)

            if resposta.stop_reason == "end_turn":
                texto = "".join(b.text for b in resposta.content if b.type == "text").strip()
                if not texto:
                    raise SemResposta("resposta vazia")
                return texto
            if resposta.stop_reason != "tool_use":
                raise SemResposta(resposta.stop_reason)

            mensagens.append({"role": "assistant", "content": resposta.content})
            mensagens.append({
                "role": "user",
                "content": [self._executar(b) for b in resposta.content if b.type == "tool_use"],
            })
        raise SemResposta(f"passou de {MAX_PASSOS} passos")

    def _executar(self, chamada) -> dict:
        resultado = {"type": "tool_result", "tool_use_id": chamada.id}
        try:
            resultado["content"] = self.ferramentas.executar(chamada.name, chamada.input)
        except ErroFerramenta as erro:
            resultado |= {"content": str(erro), "is_error": True}
        log.info("ferramenta %s: %s", chamada.name, "erro" if "is_error" in resultado else "ok")
        return resultado

    def _sistema(self) -> list[dict]:
        memorias = self.banco.memorias(MAX_MEMORIAS)
        lista = "\n".join(
            f"[{m.id}] {m.texto} (guardada em {m.quando.astimezone(self.config.fuso):%d/%m/%Y})"
            for m in memorias
        )
        return [
            {"type": "text", "text": PERSONA, "cache_control": {"type": "ephemeral"}},
            {"type": "text", "text": f"# Suas memórias\n\n{lista or 'Nenhuma ainda.'}"},
        ]

    def _conversa(self) -> list[dict]:
        mensagens = []
        for m in self.banco.conversa_recente():
            if m.papel == "user":
                horario = por_extenso(m.quando.astimezone(self.config.fuso))
                mensagens.append({"role": "user", "content": f"[{horario}] {m.texto}"})
            elif mensagens:  # a API exige que a primeira mensagem seja do usuário
                mensagens.append({"role": "assistant", "content": m.texto})
        return mensagens

    def _registrar_uso(self, resposta) -> None:
        uso = resposta.usage
        self.banco.registrar_uso(
            resposta.model,
            uso.input_tokens,
            uso.cache_read_input_tokens or 0,
            uso.cache_creation_input_tokens or 0,
            uso.output_tokens,
            self.relogio(),
        )
