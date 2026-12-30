# Compila a barra do PC para Windows sem instalar Rust na máquina:
#   docker build --output pronto .
FROM rust:1-bookworm AS obra
RUN apt-get update \
 && apt-get install -y --no-install-recommends mingw-w64 \
 && rm -rf /var/lib/apt/lists/* \
 && rustup target add x86_64-pc-windows-gnu
WORKDIR /obra
COPY . .
RUN cargo build --release --locked --features custom-protocol --target x86_64-pc-windows-gnu \
 && mkdir /pronto \
 && cp target/x86_64-pc-windows-gnu/release/capri.exe /pronto/Capri.exe \
 && cp target/x86_64-pc-windows-gnu/release/WebView2Loader.dll /pronto/

FROM scratch
COPY --from=obra /pronto /
