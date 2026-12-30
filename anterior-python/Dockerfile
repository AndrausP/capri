FROM python:3.12-slim

WORKDIR /app
COPY pyproject.toml README.md ./
COPY capri ./capri
RUN pip install --no-cache-dir .

RUN useradd --create-home capri && mkdir /dados && chown capri /dados
USER capri
ENV CAPRI_DADOS=/dados PYTHONUNBUFFERED=1
VOLUME /dados
# Python transforma SIGINT em encerramento limpo; SIGTERM seria ignorado no processo 1.
STOPSIGNAL SIGINT

CMD ["capri"]
